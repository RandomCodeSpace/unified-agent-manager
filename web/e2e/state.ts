// These helpers access only a test service's private database.
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function state<T>(config: string, read: (db: DatabaseSync) => T, write = false): T {
  const db = new DatabaseSync(path.join(config, 'uam.db'), { readOnly: !write, timeout: 5000 });
  try {
    db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    const result = read(db);
    db.exec('COMMIT');
    return result;
  } finally {
    db.close();
  }
}

export function savedThreads(config: string) {
  return state(config, (db) => {
    const rows = db.prepare('SELECT name, CAST(value AS TEXT) AS value FROM threads').all();
    return { sessions: Object.fromEntries(rows.map((r) => [String(r.name), JSON.parse(String(r.value)) as unknown])) };
  });
}

export function writeThreads(config: string, saved: { sessions: Record<string, unknown> }) {
  state(
    config,
    (db) => {
      const update = db.prepare('UPDATE threads SET value=? WHERE name=?');
      for (const [name, record] of Object.entries(saved.sessions))
        update.run(Buffer.from(JSON.stringify(record)), name);
    },
    true,
  );
}

export function savedRoutines(config: string) {
  return state(config, (db) => {
    const rows = db.prepare("SELECT name, CAST(value AS TEXT) AS value FROM state WHERE kind='web_routines'").all();
    return Object.fromEntries(rows.map((r) => [String(r.name), JSON.parse(String(r.value)) as unknown]));
  });
}

export function writeRoutines(config: string, routines: Record<string, unknown>) {
  state(
    config,
    (db) => {
      db.exec(`UPDATE state SET value=CAST(json_set(CAST(value AS TEXT),'$.web_routines',json('{}')) AS BLOB) WHERE kind='config';
             DELETE FROM state WHERE kind='web_routines'`);
      const add = db.prepare("INSERT INTO state VALUES('web_routines',?,?)");
      for (const [name, record] of Object.entries(routines)) add.run(name, Buffer.from(JSON.stringify(record)));
    },
    true,
  );
}

export function sealedSettings(config: string) {
  return state(
    config,
    (db) => db.prepare("SELECT CAST(value AS TEXT) AS data FROM state WHERE kind='config'").get()?.data,
  );
}

export function savedStats(config: string) {
  return state(
    config,
    (db) => db.prepare("SELECT CAST(data AS TEXT) AS text FROM records WHERE path='session-stats.txt'").get()?.text,
  );
}

// Refuse writes at the database boundary while reads continue to work.
export function refuseThreadWrites(config: string, refuse: boolean) {
  state(
    config,
    (db) => {
      db.exec('DROP TRIGGER IF EXISTS fail_thread_write');
      if (refuse)
        db.exec(
          "CREATE TRIGGER fail_thread_write BEFORE INSERT ON threads BEGIN SELECT RAISE(ABORT, 'test save failure'); END",
        );
    },
    true,
  );
}
