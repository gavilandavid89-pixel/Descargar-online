#!/opt/yt-dlp-venv/bin/python
"""Run yt-dlp with opt-in, privacy-safe HTTP lifecycle telemetry.

Only host, method, handler, status, duration and exception class are emitted.
URLs, paths, query strings, request/response headers and bodies are never logged.
"""
import ipaddress
import json
import os
import socket
import sys
import threading
import time
from urllib.parse import urlsplit


EVENT_PREFIX = "YTDLP_NET "


def install_public_dns_guard(socket_module=socket, cache_ttl=30, max_entries=256, clock=time.monotonic):
    """Reject non-global DNS answers and pin validated getaddrinfo results briefly."""
    original_getaddrinfo = socket_module.getaddrinfo
    cache = {}

    def guarded_getaddrinfo(host, port, *args, **kwargs):
        hostname = str(host or "").strip("[]").lower()
        key = (hostname, port, args, tuple(sorted(kwargs.items())))
        now = clock()
        cached = cache.get(key)
        if cached and now - cached[0] < cache_ttl:
            return cached[1]
        try:
            literal = ipaddress.ip_address(hostname.split("%", 1)[0])
            if not literal.is_global:
                raise OSError("Blocked non-public network destination")
        except ValueError:
            pass
        records = original_getaddrinfo(host, port, *args, **kwargs)
        addresses = []
        for record in records:
            try:
                addresses.append(ipaddress.ip_address(str(record[4][0]).split("%", 1)[0]))
            except (ValueError, IndexError, TypeError):
                raise OSError("Unverifiable network destination")
        if not addresses or any(not address.is_global for address in addresses):
            raise OSError("Blocked non-public network destination")
        if len(cache) >= max_entries:
            oldest = min(cache, key=lambda item: cache[item][0])
            cache.pop(oldest, None)
        cache[key] = (now, records)
        return records

    socket_module.getaddrinfo = guarded_getaddrinfo
    return original_getaddrinfo


def install_network_instrumentation(request_handler_cls, emit, max_inflight=8):
    request_sequence = 0
    patched_response_classes = set()
    semaphore = threading.BoundedSemaphore(max(1, min(32, int(max_inflight))))

    def release_slot(meta):
        if meta and not meta.get("slot_released"):
            meta["slot_released"] = True
            semaphore.release()

    def patch_response_class(response_cls):
        if response_cls in patched_response_classes:
            return
        patched_response_classes.add(response_cls)

        original_read = response_cls.read
        original_close = response_cls.close

        def tracked_read(response, *args, **kwargs):
            meta = getattr(response, "_ydlp_network_meta", None)
            if meta:
                meta["reading"] = True
            try:
                result = original_read(response, *args, **kwargs)
            except Exception as error:
                if meta and not meta.get("body_terminal"):
                    meta["body_terminal"] = True
                    emit({
                        "event": "http_response_body_failed",
                        "request_id": meta["request_id"],
                        "duration_ms": max(0, int((time.monotonic() - meta["started"]) * 1000)),
                        "error_type": type(error).__name__,
                    })
                    release_slot(meta)
                raise
            finally:
                if meta:
                    meta["reading"] = False
            requested_size = args[0] if args else kwargs.get("amt")
            if meta and result == b"" and requested_size != 0 and not meta.get("body_terminal"):
                meta["body_terminal"] = True
                emit({
                    "event": "http_response_body_completed",
                    "request_id": meta["request_id"],
                    "duration_ms": max(0, int((time.monotonic() - meta["started"]) * 1000)),
                })
                release_slot(meta)
            return result

        def tracked_close(response, *args, **kwargs):
            meta = getattr(response, "_ydlp_network_meta", None)
            if meta and not meta.get("reading") and not meta.get("body_terminal"):
                meta["body_terminal"] = True
                emit({
                    "event": "http_response_body_closed",
                    "request_id": meta["request_id"],
                    "duration_ms": max(0, int((time.monotonic() - meta["started"]) * 1000)),
                    "eof_observed": False,
                })
                release_slot(meta)
            return original_close(response, *args, **kwargs)

        response_cls.read = tracked_read
        response_cls.close = tracked_close

    original_send = request_handler_cls.send

    def tracked_send(handler, request):
        nonlocal request_sequence
        request_sequence += 1
        request_id = request_sequence
        started = time.monotonic()
        try:
            parsed = urlsplit(request.url)
            host = (parsed.hostname or "").lower()[:253]
        except Exception:
            host = ""
        method = str(getattr(request, "method", "GET") or "GET").upper()[:12]
        handler_name = str(getattr(handler, "RH_NAME", type(handler).__name__))[:48]

        emit({
            "event": "http_request_started",
            "request_id": request_id,
            "host": host,
            "method": method,
            "handler": handler_name,
        })
        if not semaphore.acquire(timeout=10):
            emit({
                "event": "http_request_failed",
                "request_id": request_id,
                "host": host,
                "method": method,
                "handler": handler_name,
                "duration_ms": max(0, int((time.monotonic() - started) * 1000)),
                "error_type": "NetworkConcurrencyLimit",
            })
            raise TimeoutError("yt-dlp network concurrency limit reached")
        try:
            response = original_send(handler, request)
        except Exception as error:
            emit({
                "event": "http_request_failed",
                "request_id": request_id,
                "host": host,
                "method": method,
                "handler": handler_name,
                "duration_ms": max(0, int((time.monotonic() - started) * 1000)),
                "error_type": type(error).__name__,
            })
            semaphore.release()
            raise

        try:
            response._ydlp_network_meta = {
                "request_id": request_id,
                "started": started,
                "body_terminal": False,
                "slot_released": False,
            }
            patch_response_class(type(response))
        except Exception:
            try:
                response.close()
            except Exception:
                pass
            semaphore.release()

        emit({
            "event": "http_response_headers",
            "request_id": request_id,
            "host": host,
            "method": method,
            "handler": handler_name,
            "status": int(getattr(response, "status", 0) or 0),
            "duration_ms": max(0, int((time.monotonic() - started) * 1000)),
        })
        return response

    request_handler_cls.send = tracked_send


def main():
    if os.environ.get("YTDLP_NETWORK_DIAGNOSTICS") == "1":
        from yt_dlp.networking.common import RequestHandler

        install_public_dns_guard()

        def emit(event):
            try:
                sys.stderr.write(EVENT_PREFIX + json.dumps(event, separators=(",", ":"), ensure_ascii=True) + "\n")
                sys.stderr.flush()
            except Exception:
                pass

        install_network_instrumentation(RequestHandler, emit)

    from yt_dlp import main as yt_dlp_main
    return yt_dlp_main(sys.argv[1:])


if __name__ == "__main__":
    raise SystemExit(main())
