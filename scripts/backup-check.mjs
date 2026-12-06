import { appendFile, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

// Keep the existing Dutch tracker date; the trigger itself uses fixed China time.
const dayFormat = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Amsterdam',
  year: 'numeric', month: '2-digit', day: '2-digit',
});

export function trackerDay(timestamp) {
  return dayFormat.format(new Date(timestamp));
}

function hasStats(snapshot) {
  return snapshot.bots.some(bot => !bot.stale && Number.isFinite(bot.messages));
}

export function decide(history, now) {
  const day = trackerDay(now);
  const covered = history.snapshots.some(s => trackerDay(s.timestamp) === day && hasStats(s));
  return { day, run: !covered };
}

export function verify(history, day) {
  const latest = history.snapshots.at(-1);
  if (!latest || trackerDay(latest.timestamp) !== day) {
    throw new Error('Collection did not save a snapshot for the checked tracker day.');
  }
  if (!hasStats(latest)) {
    throw new Error('No bot was collected successfully; leaving stored history unchanged.');
  }
}

async function main() {
  let history;
  try {
    history = JSON.parse(await readFile('data/history.json', 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT' || process.argv[2] !== 'decide') throw error;
    history = { snapshots: [] };
  }
  if (!Array.isArray(history.snapshots) || history.snapshots.some(s =>
    !s || typeof s.timestamp !== 'string' || !Number.isFinite(Date.parse(s.timestamp)) ||
    !Array.isArray(s.bots) || s.bots.some(bot => !bot || typeof bot !== 'object')
  )) throw new Error('Invalid stored history; refusing to run the backup.');

  if (process.argv[2] === 'verify') {
    verify(history, process.env.TRACKER_DAY);
    console.log('Verified a new snapshot for ' + process.env.TRACKER_DAY);
    return;
  }
  if (process.argv[2] !== 'decide') throw new Error('Expected decide or verify.');
  const { day, run } = decide(history, new Date());
  const message = run ? 'No saved collection for ' + day + '; backup needed.'
    : 'A collection is already saved for ' + day + '; skipping backup.';
  console.log(message);
  await appendFile(process.env.GITHUB_OUTPUT, 'run_update=' + run + '\ntracker_day=' + day + '\n');
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, message + '\n');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
