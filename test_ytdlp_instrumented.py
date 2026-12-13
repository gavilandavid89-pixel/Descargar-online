import importlib.util
import pathlib
import socket
import threading
import time
import unittest
from types import SimpleNamespace


MODULE_PATH = pathlib.Path(__file__).resolve().parents[0] / "yt_dlp_instrumented.py"
SPEC = importlib.util.spec_from_file_location("yt_dlp_instrumented", MODULE_PATH)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class FakeRequest:
    url = "https://example.com/private/path?token=do-not-log"
    method = "GET"


class FakeResponse:
    def __init__(self, chunks=(b"body", b"")):
        self.status = 200
        self.chunks = list(chunks)
        self.closed = False

    def read(self, *args, **kwargs):
        if args and args[0] == 0:
            return b""
        if not self.chunks:
            return b""
        return self.chunks.pop(0)

    def close(self, *args, **kwargs):
        self.closed = True


class InstrumentationTests(unittest.TestCase):
    def test_public_dns_guard_rejects_private_addresses(self):
        fake_socket = SimpleNamespace(getaddrinfo=lambda *args, **kwargs: [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 443))
        ])
        MODULE.install_public_dns_guard(fake_socket)
        with self.assertRaises(OSError):
            fake_socket.getaddrinfo("rebind.example", 443, 0, socket.SOCK_STREAM)

    def test_public_dns_guard_pins_validated_answer_against_rebinding(self):
        calls = []
        def lookup(host, port, *args, **kwargs):
            calls.append(host)
            address = "93.184.216.34" if len(calls) == 1 else "127.0.0.1"
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (address, port))]
        fake_socket = SimpleNamespace(getaddrinfo=lookup)
        MODULE.install_public_dns_guard(fake_socket)
        first = fake_socket.getaddrinfo("stable.example", 443, 0, socket.SOCK_STREAM)
        second = fake_socket.getaddrinfo("stable.example", 443, 0, socket.SOCK_STREAM)
        self.assertEqual(first, second)
        self.assertEqual(calls, ["stable.example"])

    def test_public_dns_guard_rejects_private_ip_literals_without_dns(self):
        calls = []
        fake_socket = SimpleNamespace(getaddrinfo=lambda *args, **kwargs: calls.append(args) or [])
        MODULE.install_public_dns_guard(fake_socket)
        with self.assertRaises(OSError):
            fake_socket.getaddrinfo("169.254.169.254", 443, 0, socket.SOCK_STREAM)
        self.assertEqual(calls, [])

    def test_records_request_headers_and_body_eof_without_url_secrets(self):
        events = []

        class Handler:
            RH_NAME = "FakeHTTP"

            def send(self, request):
                return FakeResponse()

        MODULE.install_network_instrumentation(Handler, events.append)
        response = Handler().send(FakeRequest())
        self.assertEqual(response.read(0), b"")
        self.assertEqual([event["event"] for event in events], [
            "http_request_started",
            "http_response_headers",
        ])
        self.assertEqual(response.read(), b"body")
        self.assertEqual(response.read(), b"")

        names = [event["event"] for event in events]
        self.assertEqual(names, [
            "http_request_started",
            "http_response_headers",
            "http_response_body_completed",
        ])
        self.assertEqual(events[0]["host"], "example.com")
        self.assertEqual(events[0]["method"], "GET")
        self.assertEqual(events[1]["status"], 200)
        self.assertNotIn("private", repr(events))
        self.assertNotIn("token", repr(events))
        self.assertNotIn("do-not-log", repr(events))

    def test_records_connection_error_without_error_message(self):
        events = []

        class Handler:
            RH_NAME = "FakeHTTP"

            def send(self, request):
                raise OSError("secret response body must not be logged")

        MODULE.install_network_instrumentation(Handler, events.append)
        with self.assertRaises(OSError):
            Handler().send(FakeRequest())

        self.assertEqual([event["event"] for event in events], [
            "http_request_started",
            "http_request_failed",
        ])
        self.assertEqual(events[-1]["error_type"], "OSError")
        self.assertNotIn("secret response body", repr(events))

    def test_records_body_transport_error(self):
        events = []

        class BrokenResponse:
            status = 503

            def read(self, *args, **kwargs):
                raise RuntimeError("private transport detail")

            def close(self, *args, **kwargs):
                return None

        class Handler:
            RH_NAME = "FakeHTTP"

            def send(self, request):
                return BrokenResponse()

        MODULE.install_network_instrumentation(Handler, events.append)
        response = Handler().send(FakeRequest())
        with self.assertRaises(RuntimeError):
            response.read()

        self.assertEqual(events[-1]["event"], "http_response_body_failed")
        self.assertEqual(events[-1]["error_type"], "RuntimeError")
        self.assertNotIn("private transport detail", repr(events))




    def test_http_request_slots_are_released_when_response_closes(self):
        events = []
        class SlotResponse:
            status = 200
            def __init__(self):
                self.closed = False
            def read(self, *args, **kwargs):
                return b""
            def close(self, *args, **kwargs):
                self.closed = True
        class Handler:
            RH_NAME = "FakeHTTP"
            def send(self, request):
                return SlotResponse()
        MODULE.install_network_instrumentation(Handler, events.append, max_inflight=1)
        first = Handler().send(FakeRequest())
        second = []
        worker = threading.Thread(target=lambda: second.append(Handler().send(FakeRequest())))
        worker.start()
        time.sleep(0.05)
        self.assertEqual(second, [])
        first.close()
        worker.join(timeout=1)
        self.assertEqual(len(second), 1)
        second[0].close()


if __name__ == "__main__":
    unittest.main()