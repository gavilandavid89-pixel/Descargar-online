'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createTickRecorder, monitorChildProcess, readProcessCounters } = require('../transcription/ticks');

test('los ticks se guardan en JSONL con secuencia y diferencias temporales', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'transcription-ticks-'));
    try {
        const job = { id: 'job-test', createdAt: Date.now() - 25 };
        const recorder = createTickRecorder(root, job);
        recorder.record('job_started');
        await new Promise(resolve => setTimeout(resolve, 8));
        recorder.record('process_cpu_activity', { process: 'ffmpeg', cpuTicksDelta: 2 });
        await recorder.flush();

        const history = await recorder.readAll();
        assert.equal(history.length, 2);
        assert.equal(history[0].sequence, 1);
        assert.equal(history[1].sequence, 2);
        assert.equal(history[1].type, 'process_cpu_activity');
        assert.equal(history[1].process, 'ffmpeg');
        assert.ok(history[1].deltaMs >= 1);
        assert.ok(history[1].elapsedMs >= history[1].deltaMs);
        assert.equal(job.tickCount, 2);
        assert.ok(job.lastActivityAt);
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('el monitor detecta consumo real de CPU e informa el intervalo medido', { skip: process.platform !== 'linux' }, async () => {
    const child = spawn(process.execPath, [
        '-e',
        'const until = Date.now() + 550; while (Date.now() < until) { Math.sqrt(Math.random()); }'
    ], { stdio: 'ignore' });
    const events = [];
    const stop = monitorChildProcess(child, (type, details) => events.push({ type, details }), 100);
    try {
        await new Promise((resolve, reject) => {
            child.once('error', reject);
            child.once('close', resolve);
        });
        const countAtClose = events.length;
        await new Promise(resolve => setTimeout(resolve, 180));
        assert.equal(events.length, countAtClose, 'el monitor debe detenerse automáticamente al cerrar el hijo');
    } finally {
        stop();
    }
    const cpu = events.find(event => event.type === 'process_cpu_activity');
    assert.ok(cpu && cpu.details.cpuTicksDelta > 0, 'debe registrar el incremento real de CPU');
    assert.ok(cpu.details.sampleIntervalMs > 0, 'debe informar el intervalo entre muestras');
});

test('readProcessCounters rechaza PID inválido y devuelve identidad del proceso actual', { skip: process.platform !== 'linux' }, async () => {
    assert.equal(await readProcessCounters(-1), null);
    const counters = await readProcessCounters(process.pid);
    assert.ok(counters);
    assert.ok(Number.isFinite(counters.startTimeTicks));
    assert.ok(Number.isFinite(counters.cpuTicks));
});

test('el manager instrumenta ffprobe, conversión FFmpeg y la inferencia Whisper', async () => {
    const manager = await fs.readFile(path.join(__dirname, '..', 'transcription', 'manager.js'), 'utf8');
    const router = await fs.readFile(path.join(__dirname, '..', 'transcription', 'router.js'), 'utf8');
    const ticks = await fs.readFile(path.join(__dirname, '..', 'transcription', 'ticks.js'), 'utf8');
    assert.match(manager, /const remoteSource=job\.remoteStreamFactory\?await job\.remoteStreamFactory\(details=>record\(job,'remote_audio_stream_retry',details\)\):null/);
    assert.match(manager, /probeDuration\(inputSource,processActivity\(job,'ffprobe'\)\)/);
    assert.match(manager, /remoteSource\?\.stream\|\|null/);
    assert.match(manager, /processActivity\(job,'ffmpeg'\)/);
    assert.match(manager, /processActivity\(job,'whisper'\)/);
    assert.match(manager, /engine_progress/);
    assert.match(ticks, /process_cpu_activity/);
    assert.match(router, /router\.get\('\/jobs\/:id\/ticks'/);
    assert.match(router, /manager\.getTicks\(req\.params\.id\)/);
});

test('los metadatos no pueden sobrescribir la secuencia ni los tiempos del tick', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'transcription-ticks-'));
    try {
        const recorder = createTickRecorder(root, { id: 'reserved-fields', createdAt: Date.now() });
        const event = recorder.record('real_activity', { sequence: 900, type: 'fake', at: 0, deltaMs: -5 });
        await recorder.flush();
        assert.equal(event.sequence, 1);
        assert.equal(event.type, 'real_activity');
        assert.notEqual(event.at, 0);
        assert.ok(event.deltaMs >= 0);
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('el recorder informa si no puede persistir los ticks', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'transcription-ticks-'));
    try {
        const recorder = createTickRecorder(root, { id: 'write-error', createdAt: Date.now() });
        await fs.rm(path.join(root, 'ticks'), { recursive: true, force: true });
        await fs.writeFile(path.join(root, 'ticks'), 'not-a-directory');
        recorder.record('activity');
        await assert.rejects(recorder.flush());
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('un proceso que queda inactivo deja de emitir ticks de CPU tras su actividad inicial', { skip: process.platform !== 'linux' }, async () => {
    const child = spawn(process.execPath, [
        '-e',
        "const end=Date.now()+80;while(Date.now()<end){Math.sqrt(Math.random())}process.stdout.write('READY\\n');setTimeout(()=>{},500);"
    ], { stdio: ['ignore', 'pipe', 'ignore'] });
    const events = [];
    let idleStartedAt = 0;
    child.stdout.on('data', chunk => {
        if (!idleStartedAt && chunk.toString().includes('READY')) idleStartedAt = Date.now();
    });
    const stop = monitorChildProcess(child, (type, details) => events.push({ type, details, at: Date.now() }), 100);
    try {
        await new Promise((resolve, reject) => {
            child.once('error', reject);
            child.once('close', resolve);
        });
    } finally {
        stop();
    }
    assert.ok(idleStartedAt > 0, 'el proceso debe señalar cuándo empieza a esperar');
    const cpuAfterIdle = events.filter(event =>
        event.type === 'process_cpu_activity' && event.at > idleStartedAt + 300
    );
    assert.ok(cpuAfterIdle.length <= 1,
        'un único muestreo retrasado puede llegar tras READY, pero un proceso inactivo no debe generar ticks de CPU repetidos');
});

test('el monitor detecta actividad real de lectura y escritura', { skip: process.platform !== 'linux' }, async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'transcription-io-'));
    const sampleFile = path.join(root, 'sample.bin');
    try {
        await fs.writeFile(sampleFile, Buffer.alloc(1024 * 1024));
        const child = spawn(process.execPath, [
            '-e',
            "const fs=require('node:fs');const fd=fs.openSync(process.argv[1],'r');const b=Buffer.alloc(65536);const end=Date.now()+550;while(Date.now()<end){fs.readSync(fd,b,0,b.length,0)}fs.closeSync(fd);",
            sampleFile
        ], { stdio: 'ignore' });
        const events = [];
        const stop = monitorChildProcess(child, (type, details) => events.push({ type, details }), 100);
        try {
            await new Promise((resolve, reject) => {
                child.once('error', reject);
                child.once('close', resolve);
            });
        } finally {
            stop();
        }
        const io = events.find(event => event.type === 'process_io_activity' && event.details.rchar > 0);
        assert.ok(io, 'debe registrar bytes leídos por el proceso');
        assert.ok(io.details.sampleIntervalMs > 0);
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});
