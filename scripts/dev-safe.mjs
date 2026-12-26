// 本機安全測試用:用「假的」雲端金鑰把網站跑起來。
//
// 為什麼需要:專案的 .env 放的是正式站的 Cloudinary 金鑰,直接 `npm run dev` 或 `next start`
// 讀寫的就是正式的佇列與 Threads 憑證,在本機打一下 /api/cron/tick 就會真的發文到 Threads。
// 這支腳本先把那些金鑰換成假的再啟動(Next 不會拿 .env 的值蓋掉已經存在的環境變數),
// 所以它讀不到正式資料、拿不到 token、也發不了文,可以放心測登入、排程密鑰這些檢查。
//
// 用法(先 `npm run build`;加 --dev 就不用):
//   node scripts/dev-safe.mjs [port] [--dev] [--no-secrets] [--preload=<檔案>]
//     --dev             開發模式:改了程式畫面馬上跟著變,不用重新 build
//     --no-secrets      不設 SITE_PASSWORD、CRON_SECRET、TOKEN_SECRET,用來測「還沒設環境變數」時的反應(看 lib/site-auth.js 的 AUTH_REQUIRED)
//     --preload=<檔案>  啟動網站之前先載入一支模組。例如把 Cloudinary、Threads 的連線換成假的,
//                       就能離線把「排程發文」「換 token」整套流程跑一遍
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = process.argv.find((a) => /^\d+$/.test(a)) || '3491';
const dev = process.argv.includes('--dev');
const noSecrets = process.argv.includes('--no-secrets');
const preload = (process.argv.find((a) => a.startsWith('--preload=')) || '').slice('--preload='.length);

const env = {
  ...process.env,
  // 假金鑰:不存在的 cloud、無效的 key。任何讀寫都會被 Cloudinary 拒絕。
  CLOUDINARY_CLOUD_NAME: 'safe-test-no-such-cloud',
  CLOUDINARY_API_KEY: '000000000000000',
  CLOUDINARY_API_SECRET: 'safe-test-not-a-real-secret',
  ANTHROPIC_API_KEY: 'safe-test-not-a-real-key',
  KIE_API_KEY: 'safe-test-not-a-real-key',
  // 測試用的值,只在本機這個假環境有效,跟正式站設的無關
  SITE_PASSWORD: 'safe-test-password',
  CRON_SECRET: 'safe-test-cron-secret',
  TOKEN_SECRET: 'safe-test-token-secret',
  // 設成空字串而不是刪掉:刪掉的話,哪天 .env 裡有同名的值就會被 Next 讀進來
  THREADS_USER_ID: '',
  THREADS_ACCESS_TOKEN: '',
  CLOUDINARY_UPLOAD_PRESET: '',
};
if (noSecrets) { env.SITE_PASSWORD = ''; env.CRON_SECRET = ''; env.TOKEN_SECRET = ''; }
if (preload) env.NODE_OPTIONS = `${env.NODE_OPTIONS || ''} --import ${pathToFileURL(path.resolve(preload)).href}`.trim();

const nextBin = path.join(root, 'node_modules', 'next', 'dist', 'bin', 'next');
console.log(`[dev-safe] 假金鑰模式,port ${port}${noSecrets ? ',不設 SITE_PASSWORD / CRON_SECRET / TOKEN_SECRET' : ''}${preload ? `,先載入 ${preload}` : ''}`);
const child = spawn(process.execPath, [nextBin, dev ? 'dev' : 'start', '-p', port], { cwd: root, env, stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 0));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
