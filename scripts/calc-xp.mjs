#!/usr/bin/env node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const DEFAULT_BACKUP_DIR = path.join(
  os.homedir(),
  ".config",
  "superProductivity",
  "backup"
);

const DEFAULT_RULES = [
  {
    key: "god of war",
    xp: 40,
    patterns: ["god of war", "god-of-war", "godofwar", "gow"],
  },
  {
    key: "pain in the ass",
    xp: 30,
    patterns: ["pain in the ass", "pain-in-the-ass", "pain"],
  },
  {
    key: "doables",
    xp: 20,
    patterns: ["doables", "doable"],
  },
  {
    key: "peanuts",
    xp: 10,
    patterns: ["peanuts", "peanut"],
  },
];

function isObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function escapeCsv(value) {
  const s = String(value ?? "");
  if (/[",\n]/.test(s)) return `"${s.replaceAll('"', '""')}"`;
  return s;
}

async function readJson(filePath) {
  const raw = await fs.readFile(filePath, "utf8");
  return JSON.parse(raw);
}

async function newestJsonInDir(dir) {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const files = [];

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".json")) continue;
      const full = path.join(dir, entry.name);
      const stat = await fs.stat(full);
      files.push({ full, mtimeMs: stat.mtimeMs });
    }

    files.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return files[0]?.full ?? null;
  } catch {
    return null;
  }
}

async function loadRules() {
  const rulesFile = path.resolve(process.cwd(), "config", "xp-rules.json");
  try {
    const raw = await fs.readFile(rulesFile, "utf8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_RULES;

    return parsed
      .filter(isObject)
      .map((r) => ({
        key: String(r.key ?? r.title ?? "unknown"),
        xp: Number(r.xp ?? 0),
        patterns: Array.isArray(r.patterns) ? r.patterns.map(String) : [],
      }));
  } catch {
    return DEFAULT_RULES;
  }
}

async function loadShop() {
  const shopFile = path.resolve(process.cwd(), "config", "shop.json");
  try {
    const raw = await fs.readFile(shopFile, "utf8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    return parsed
      .filter(isObject)
      .map((item) => ({
        id: String(item.id ?? item.name ?? "item"),
        name: String(item.name ?? "Unnamed Item"),
        cost: Number(item.cost ?? 0),
        description: String(item.description ?? ""),
      }));
  } catch {
    return [];
  }
}

function getTaskEntities(root) {
  const entities = root?.data?.task?.entities;
  return isObject(entities) ? Object.values(entities) : [];
}

function getTagEntities(root) {
  return isObject(root?.data?.tag?.entities) ? root.data.tag.entities : {};
}

function resolveTagTitle(tagId, tagEntities) {
  const tag = tagEntities?.[tagId];
  return tag?.title ?? tag?.name ?? String(tagId);
}

function getTaskTags(task, tagEntities) {
  if (!Array.isArray(task?.tagIds)) return [];
  return task.tagIds.map((id) => resolveTagTitle(id, tagEntities));
}

function getDifficultyFromTags(tagTitles, rules) {
  const joined = tagTitles.join(" ").toLowerCase();

  for (const rule of rules) {
    for (const pattern of rule.patterns) {
      if (joined.includes(pattern.toLowerCase())) return rule;
    }
  }

  return null;
}

function isCompleted(task) {
  return Boolean(task?.isDone && task?.doneOn);
}

function toISODate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function previousDay(isoDate) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function currentStreak(doneDaysSet) {
  if (doneDaysSet.size === 0) return 0;

  const latest = [...doneDaysSet].sort().at(-1);
  if (!latest) return 0;

  let streak = 0;
  let cursor = latest;

  while (doneDaysSet.has(cursor)) {
    streak += 1;
    cursor = previousDay(cursor);
  }

  return streak;
}

async function writeCsv(filePath, rows, headers) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });

  const lines = [
    headers.map(escapeCsv).join(","),
    ...rows.map((row) => headers.map((h) => escapeCsv(row[h])).join(",")),
  ];

  await fs.writeFile(filePath, lines.join("\n"), "utf8");
}

function coinsFromXp(xp) {
  return Math.floor(xp / 10);
}

async function main() {
  const args = process.argv.slice(2);

  let inputFile = null;
  let csvOut = null;
  let dailyCsvOut = null;
  let jsonOut = null;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];

    if (a === "--csv") {
      csvOut = args[++i];
    } else if (a === "--daily-csv") {
      dailyCsvOut = args[++i];
    } else if (a === "--json") {
      jsonOut = args[++i];
    } else if (!a.startsWith("-") && !inputFile) {
      inputFile = a;
    }
  }

  if (!inputFile) {
    inputFile = await newestJsonInDir(DEFAULT_BACKUP_DIR);
  }

  if (!inputFile) {
    console.error(
      `No JSON file found.\n\nPass a file explicitly:\n  node scripts/calc-xp.mjs ~/Downloads/sp-data.json --csv out/completed-tasks.csv --daily-csv out/daily-summary.csv --json out/report.json\n\nOr let it auto-read the newest backup in:\n  ${DEFAULT_BACKUP_DIR}`
    );
    process.exit(1);
  }

  inputFile = path.isAbsolute(inputFile)
    ? inputFile
    : path.resolve(process.cwd(), inputFile);

  const rules = await loadRules();
  const shop = await loadShop();
  const root = await readJson(inputFile);

  const tasks = getTaskEntities(root);
  const tagEntities = getTagEntities(root);

  if (tasks.length === 0) {
    console.error("No tasks found at data.task.entities in this JSON file.");
    console.error("Top-level keys:", Object.keys(root ?? {}));
    process.exit(1);
  }

  let totalXp = 0;
  let completedCount = 0;
  const doneDays = new Set();
  const completedTasks = [];
  const byDifficulty = Object.fromEntries(
    rules.map((r) => [r.key, 0]).concat([["uncategorized", 0]])
  );

  for (const task of tasks) {
    if (!isCompleted(task)) continue;

    completedCount += 1;
    const doneDate = toISODate(task.doneOn);
    doneDays.add(doneDate);

    const tagTitles = getTaskTags(task, tagEntities);
    const difficulty = getDifficultyFromTags(tagTitles, rules);
    const xp = difficulty?.xp ?? 0;

    totalXp += xp;
    if (difficulty) {
      byDifficulty[difficulty.key] += xp;
    }

    completedTasks.push({
      title: task.title ?? "(untitled task)",
      xp,
      difficulty: difficulty?.key ?? "uncategorized",
      tags: tagTitles.join(" | "),
      doneOn: new Date(task.doneOn).toISOString(),
      doneDate,
    });
  }

  const streak = currentStreak(doneDays);
  const coins = coinsFromXp(totalXp);

  const shopState = shop.map((item) => ({
    ...item,
    affordable: coins >= item.cost,
    remaining: Math.max(0, item.cost - coins),
  }));

  const bestAffordable = shopState
    .filter((item) => item.affordable)
    .sort((a, b) => b.cost - a.cost)[0] ?? null;

  const dailyMap = new Map();
  for (const row of completedTasks) {
    const prev = dailyMap.get(row.doneDate) ?? {
      date: row.doneDate,
      count: 0,
      xp: 0,
      coins: 0,
    };
    prev.count += 1;
    prev.xp += row.xp;
    prev.coins += coinsFromXp(row.xp);
    dailyMap.set(row.doneDate, prev);
  }

  const dailyRows = [...dailyMap.values()].sort((a, b) =>
    a.date.localeCompare(b.date)
  );

  console.log(`File: ${inputFile}`);
  console.log(`Completed tasks: ${completedCount}`);
  console.log(`Current streak: ${streak} day(s)`);
  console.log(`Total XP: ${totalXp}`);
  console.log(`Coins: ${coins}`);

  console.log("\nXP by difficulty:");
  for (const [label, value] of Object.entries(byDifficulty)) {
    console.log(`  - ${label}: ${value}`);
  }

  console.log("\nCompleted tasks:");
  for (const row of completedTasks) {
    const tags = row.tags ? ` [${row.tags}]` : "";
    console.log(`  - ${row.title} → ${row.xp} XP (${row.difficulty})${tags}`);
  }

  console.log("\nShop:");
  for (const item of shopState) {
    const status = item.affordable ? "buyable" : `need ${item.remaining} more`;
    console.log(`  - ${item.name} (${item.cost} coins) → ${status}`);
  }

  if (bestAffordable) {
    console.log(`\nBest thing you can buy now: ${bestAffordable.name}`);
  }

  if (csvOut) {
    await writeCsv(
      csvOut,
      completedTasks,
      ["doneDate", "doneOn", "title", "difficulty", "xp", "tags"]
    );
    console.log(`\nWrote CSV: ${csvOut}`);
  }

  if (dailyCsvOut) {
    await writeCsv(dailyCsvOut, dailyRows, ["date", "count", "xp", "coins"]);
    console.log(`Wrote daily CSV: ${dailyCsvOut}`);
  }

  if (jsonOut) {
    await fs.mkdir(path.dirname(jsonOut), { recursive: true });
    await fs.writeFile(
      jsonOut,
      JSON.stringify(
        {
          sourceFile: inputFile,
          completedCount,
          totalXp,
          coins,
          streak,
          byDifficulty,
          completedTasks,
          dailyRows,
          shop: shopState,
          bestAffordable,
        },
        null,
        2
      ),
      "utf8"
    );
    console.log(`Wrote JSON: ${jsonOut}`);
  }
}

main().catch((err) => {
  console.error(err?.stack || err);
  process.exit(1);
});