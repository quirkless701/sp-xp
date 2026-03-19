import chokidar from "chokidar";
import { exec } from "child_process";
import path from "path";

const DATA_DIR = path.resolve("data");

console.log(`👀 Watching folder: ${DATA_DIR}`);

let timeout = null;

const runXP = (file) => {
  console.log(`\n📥 Change detected: ${path.basename(file)}`);

  exec(
    `node scripts/calc-xp.mjs --csv out/completed-tasks.csv --daily-csv out/daily-summary.csv --json out/report.json ${file}`,
    (err, stdout, stderr) => {
      if (err) {
        console.error("❌ Error running XP script:", err.message);
        return;
      }

      console.log("⚙️  Recomputing XP...");
      console.log(stdout);

      if (stderr) console.error(stderr);

      console.log("✅ Updated:");
      console.log("   → out/report.json");
      console.log("   → out/completed-tasks.csv");
      console.log("   → out/daily-summary.csv\n");
    }
  );
};

const watcher = chokidar.watch(DATA_DIR, {
  ignoreInitial: false,
  persistent: true,
});

watcher.on("add", (file) => {
  if (file.endsWith(".json")) {
    clearTimeout(timeout);
    timeout = setTimeout(() => runXP(file), 300);
  }
});

watcher.on("change", (file) => {
  if (file.endsWith(".json")) {
    clearTimeout(timeout);
    timeout = setTimeout(() => runXP(file), 300);
  }
});