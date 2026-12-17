/**
 * 이 PC에 설치된 Office로 문서를 바꾼다.
 * - 옛 형식(doc · xls · ppt 등) → 새 형식: 그다음은 officeText.js가 읽는다
 * - 차트 · 도형이 있는 문서 → PDF: 보이는 모양 그대로 AI가 확인한다
 * - AI가 열 수 없는 그림(emf · wmf · bmp · tif) → png (Office가 없어도 됨, Windows 기능)
 *
 * 원본은 읽기 전용으로 열고 매크로는 끈다. 우리가 새로 띄운 Office만 끄고, 사용자가 쓰던 창은 건드리지 않는다.
 */
const { execFile, execFileSync } = require("child_process");
const path = require("path");

const SCRIPT = path.join(__dirname, "officeConvert.ps1");
const TIMEOUT_MS = 180 * 1000;
const PROG_ID = { word: "Word.Application", excel: "Excel.Application", ppt: "PowerPoint.Application" };

const installed = {};
function hasOffice(app) {
  if (installed[app] === undefined) {
    try {
      execFileSync("reg", ["query", `HKCR\\${PROG_ID[app]}\\CLSID`], { stdio: "ignore", windowsHide: true });
      installed[app] = true;
    } catch {
      installed[app] = false;
    }
  }
  return installed[app];
}

function run(args) {
  return new Promise((resolve, reject) => {
    const child = execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, ...args], { windowsHide: true, timeout: TIMEOUT_MS }, (err, stdout, stderr) => {
      if (!err) return resolve();
      if (err.killed) {
        // 창이 떠서 멈춘 Office가 남지 않게, 스크립트가 새로 띄운 것만 끈다
        const pid = (out.match(/PID (\d+)/) || [])[1];
        if (pid) execFile("taskkill", ["/pid", pid, "/T", "/F"], { windowsHide: true }, () => {});
        return reject(new Error("Office로 여는 데 시간이 너무 오래 걸렸습니다"));
      }
      console.error("[officeConvert]", stderr.trim().slice(0, 500));
      reject(new Error("Office로 열지 못했습니다 (암호가 걸렸거나 손상됐을 수 있음)"));
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
  });
}

// Office를 한 번에 하나만 띄운다
let queue = Promise.resolve();
const next = (args) => (queue = queue.catch(() => {}).then(() => run(args)));

/** @param {"word"|"excel"|"ppt"} app @param {"open"|"pdf"} to 새 형식 또는 PDF */
const convert = (app, from, out, to) => next(["-App", app, "-In", from, "-Out", out, "-To", to]);
/** 폴더 안의 emf · wmf · bmp · tif마다 같은 이름의 png를 만든다 */
const convertPictures = (dir) => next(["-App", "image", "-In", dir]);

module.exports = { hasOffice, convert, convertPictures };
