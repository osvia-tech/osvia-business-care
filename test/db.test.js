import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { openDatabase, transaction } from "../server/db.js";

function probeDb() {
  const db = openDatabase(":memory:");
  db.exec("CREATE TABLE tx_probe (id INTEGER PRIMARY KEY, value TEXT NOT NULL)");
  return db;
}

function count(db) {
  return db.prepare("SELECT COUNT(*) AS n FROM tx_probe").get().n;
}

describe("database transactions", () => {
  test("a failed transaction rolls back and leaves the connection usable", () => {
    const db = probeDb();
    assert.throws(() => transaction(db, () => {
      db.prepare("INSERT INTO tx_probe (value) VALUES (?)").run("discarded");
      throw new Error("stop here");
    }), /stop here/);
    assert.equal(count(db), 0);

    transaction(db, () => db.prepare("INSERT INTO tx_probe (value) VALUES (?)").run("kept"));
    assert.equal(count(db), 1);
    db.close();
  });

  test("nested transactions join the outer transaction and roll back together", () => {
    const db = probeDb();
    transaction(db, () => {
      db.prepare("INSERT INTO tx_probe (value) VALUES (?)").run("outer");
      transaction(db, () => db.prepare("INSERT INTO tx_probe (value) VALUES (?)").run("nested"));
    });
    assert.equal(count(db), 2);

    assert.throws(() => transaction(db, () => {
      db.prepare("INSERT INTO tx_probe (value) VALUES (?)").run("outer-fail");
      transaction(db, () => {
        db.prepare("INSERT INTO tx_probe (value) VALUES (?)").run("nested-fail");
        throw new Error("nested stop");
      });
    }), /nested stop/);
    assert.equal(count(db), 2);
    db.close();
  });
});
