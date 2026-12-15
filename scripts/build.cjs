const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname, '..');

function npm(args, cwd, env = process.env) {
    // Use npm's JS entrypoint so Windows does not need shell command interpolation.
    const result = spawnSync(process.execPath, [process.env.npm_execpath, ...args], {
        cwd, stdio: 'inherit', env
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
        throw new Error(`npm ${args.join(' ')} failed (status ${result.status ?? 'unknown'}${result.signal ? `, signal ${result.signal}` : ''})`);
    }
}

for (const part of ['server', 'client']) {
    npm(['ci', '--include=dev', '--ignore-scripts', '--no-audit', '--no-fund'], path.join(root, part), {
        ...process.env,
        NODE_ENV: 'development'
    });
}
npm(['run', 'build'], path.join(root, 'client'), {
    ...process.env,
    NODE_ENV: 'production'
});

// The deploy validator loads Production's .env before starting this build.
// Tests must never inherit those DB credentials, integrations, or upload paths.
const testUploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kol-pfm-dashboard-test-'));
const testEnv = {
    // Only inherit OS settings needed to run Node and npm, never service configuration.
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) =>
        /^(path|pathext|systemroot|windir|comspec|temp|tmp|tmpdir|home|userprofile|appdata|localappdata|homedrive|homepath|lang|lc_all)$/i.test(name))),
    NODE_ENV: 'test',
    TZ: 'Asia/Bangkok',
    DB_HOST: '127.0.0.1',
    DB_PORT: '1',
    DB_NAME: 'kol_pfm_test_only',
    DB_USER: 'kol_pfm_test_only',
    DB_PASSWORD: 'kol_pfm_test_only',
    PGHOST: '127.0.0.1',
    PGPORT: '1',
    PGDATABASE: 'kol_pfm_test_only',
    PGUSER: 'kol_pfm_test_only',
    PGPASSWORD: 'kol_pfm_test_only',
    UPLOAD_DIR: testUploadDir,
    JWT_SECRET: 'isolated-kol-pfm-tests-only-secret',
    BEAUTERRY_PFM_SYNC_ENABLED: 'false',
    WEBOOSTX_PFM_SYNC_ENABLED: 'false',
    KOL_CONTENT_EXPORT_ENABLED: 'false'
};
for (const key of ['DATABASE_URL', 'PGSSLMODE', 'BEAUTERRY_PFM_EXPORT_KEY', 'WEBOOSTX_PFM_EXPORT_KEY', 'KOL_CONTENT_EXPORT_KEY']) {
    delete testEnv[key];
}
try {
    // Per-test timeouts do not terminate the test runner when a test leaks an
    // active handle. Force the runner to exit after reporting all test results
    // so a leaked socket/timer cannot hold the deployment until its 15-minute
    // outer timeout.
    const run = spawnSync(process.execPath, [process.env.npm_execpath, 'test', '--',
        '--test-concurrency=4', '--test-timeout=60000', '--test-force-exit'], {
        cwd: root, env: testEnv, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024
    });
    if (run.error || run.status !== 0) {
        // The controller keeps only the start of stderr. Never print test data or service settings.
        const failures = [...new Set(Array.from((run.stdout || '').matchAll(/([a-z0-9_-]+\.test\.cjs):(\d+):\d+/gi),
            match => match[1] + ':' + match[2]))].slice(0, 5);
        console.error('KOL test failures: ' + (failures.join(', ') || 'runner failed') + ' status=' + run.status);
        throw new Error('Isolated KOL tests failed');
    }
    process.stdout.write(run.stdout);
} finally {
    fs.rmSync(testUploadDir, { recursive: true, force: true });
}

// we-platform loads production environment before build. Fail before its PM2 restart.
if (process.env.NODE_ENV === 'production') npm(['run', 'check:production'], root);
