# R11a: Lost update on `library_entry.hours_played`

## Scenario

A user has the same library entry open on two devices: a laptop (Session A) and a phone (Session B). The library page loads the entry's `hours_played`. The user adds playtime on each device, and each device saves the total it computed from the value it loaded.

The app's save endpoint, `PUT /api/users/{user_id}/library/{game_id}` in `backend/main.py`, writes that total as an absolute value:

```sql
UPDATE library_entry
SET status = %s, hours_played = %s
WHERE user_id = %s AND game_id = %s;
```

The read (page load) and the write (save) are separate requests, and the backend connects with `autocommit=True`, so nothing ties the read to the write. This is a read-modify-write: read the hours, decide the new total, write it.

Row used, from the production database:

| user_id | username | game_id | title | status | hours_played |
|---|---|---|---|---|---|
| 15 | lazyfalcon1552 | 121129 | SincereMen | playing | 14.4 |

- Session A adds 2 hours and computes 14.4 + 2 = 16.4.
- Session B adds 3 hours and computes 14.4 + 3 = 17.4.
- **Correct result:** both play sessions happened, so the row should end at 14.4 + 2 + 3 = **19.4**. Either serial order (A then B, or B then A) gives 19.4.

Each session is a separate `mysql` client connected to the same database. In each session, the `SELECT` stands in for the page load and the `UPDATE` for the save, with the value computed from that session's `SELECT` typed in as a constant, as the app sends it.

## Run 1: autocommit (how the app runs today)

Each statement is its own transaction.

| Step | Session A | Session B | Result |
|---|---|---|---|
| 1 | `SELECT hours_played FROM library_entry WHERE user_id = 15 AND game_id = 121129;` | | 14.4 |
| 2 | | `SELECT hours_played FROM library_entry WHERE user_id = 15 AND game_id = 121129;` | 14.4 |
| 3 | `UPDATE library_entry SET hours_played = 16.4 WHERE user_id = 15 AND game_id = 121129;` | | 1 row changed (0.01 sec) |
| 4 | | `UPDATE library_entry SET hours_played = 17.4 WHERE user_id = 15 AND game_id = 121129;` | 1 row changed (0.00 sec) |
| 5 | `SELECT hours_played FROM library_entry WHERE user_id = 15 AND game_id = 121129;` | | **17.4** |

**Final row:** 17.4. **Correct row:** 19.4. Session A's 2 hours are lost.

The values confirm the order. Session B read 14.4, so its read came before Session A's write (otherwise it would have read 16.4). The row ended at 17.4, so Session B's write came after Session A's.

## Run 2: explicit transactions at the default isolation level

The same interleaving, with each session wrapped in `BEGIN` ... `COMMIT`. MySQL's default isolation level is `REPEATABLE READ`.

| Step | Session A | Session B | Result |
|---|---|---|---|
| 1 | `BEGIN;` | | |
| 2 | `SELECT hours_played FROM library_entry WHERE user_id = 15 AND game_id = 121129;` | | 14.4 |
| 3 | | `BEGIN;` | |
| 4 | | `SELECT hours_played FROM library_entry WHERE user_id = 15 AND game_id = 121129;` | 14.4 |
| 5 | `UPDATE library_entry SET hours_played = 16.4 WHERE user_id = 15 AND game_id = 121129;` | | 1 row changed (0.00 sec) |
| 6 | | `UPDATE library_entry SET hours_played = 17.4 WHERE user_id = 15 AND game_id = 121129;` | **blocks** |
| 7 | `COMMIT;` | | (0.01 sec). Session B's `UPDATE` returns: 1 row changed (**9.76 sec**) |
| 8 | | `COMMIT;` | (0.00 sec) |
| 9 | `SELECT hours_played FROM library_entry WHERE user_id = 15 AND game_id = 121129;` | | **17.4** |

**Final row:** 17.4. **Correct row:** 19.4. Session A's 2 hours are still lost.

Session B's `UPDATE` waited 9.76 seconds for Session A's exclusive lock on the row. MySQL holds write locks until commit (strict two-phase locking), so B could not write until A committed. When A committed, B's `UPDATE` went ahead and overwrote 16.4 with 17.4.

Transactions alone do not fix this:

- Under `REPEATABLE READ`, a plain `SELECT` is a snapshot read and takes no shared lock, so nothing stops B from reading 14.4 while A is about to change it.
- B decided its new total (17.4) from that snapshot. The lock on the write only makes the two writes take turns. B still writes a value based on the stale read.
- B's `UPDATE` sets a constant. It does not look at the 16.4 that A committed, so it overwrites it.

## The anomaly: lost update

Let x be `hours_played` for (user 15, game 121129). Both runs produce this history:

```
r_A(x) r_B(x) w_A(x) w_B(x)
```

Conflicting pairs (different transactions, same item, at least one write):

| Pair | Order | Edge |
|---|---|---|
| r_A(x), w_B(x) | r_A < w_B | A → B |
| r_B(x), w_A(x) | r_B < w_A | B → A |
| w_A(x), w_B(x) | w_A < w_B | A → B |

The serialization graph has edges A → B and B → A, which form a cycle, so the history is not conflict-serializable. Both serial histories give 19.4. This one gives 17.4.

This is a **lost update**: both transactions read the same value, and the second write overwrites the first without having seen it. The final row is still valid (it passes `CHECK (hours_played >= 0)`), but it no longer equals the total time the user played, so the database is left inconsistent with what really happened.

The same `PUT` also overwrites `status` with the value the device loaded. If Session A marks the game `completed` and Session B, still showing `playing`, saves new hours afterwards, the row goes back to `playing`. The two edits change different fields, but the update is lost the same way.

## Cleanup

After both runs, the row was restored to its production value:

```sql
UPDATE library_entry SET hours_played = 14.4 WHERE user_id = 15 AND game_id = 121129;
```

## Environment

- MySQL 8.0.46 (`mysql:8.0` Docker image), transaction isolation `REPEATABLE-READ`, `innodb_lock_wait_timeout` 50 seconds
- Production database (`library_entry` has 125,339 rows), loaded with `sql/load_production.sql`
- Intel Core i9-9900K (16 threads), 16 GB RAM, Windows with WSL2
- Two interactive `mysql` clients: `docker compose exec mysql mysql -u cs348_app -pcs348_pass --prompt="A> " cs348` (and `"B> "` for Session B)
