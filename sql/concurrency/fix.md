# R11b: Fixing the lost update with an optimistic check

The anomaly is described in [anomaly.md](anomaly.md): two devices load the same library entry, each saves a total computed from the value it loaded, and the second save overwrites the first.

## What we changed

The save now only succeeds if the row still has the values the device loaded. The `UPDATE` gets two extra conditions:

Before:

```sql
UPDATE library_entry
SET status = %s, hours_played = %s
WHERE user_id = %s AND game_id = %s;
```

After:

```sql
UPDATE library_entry
SET status = %s, hours_played = %s
WHERE user_id = %s AND game_id = %s
  AND status = %s AND hours_played = %s;   -- the values the device loaded
```

If another device changed the row after this device loaded it, the conditions do not match, so the `UPDATE` matches 0 rows and writes nothing. The application treats that as a conflict and asks the user to reload and save again.

In the application:

- `backend/main.py`: the body of `PUT /api/users/{user_id}/library/{game_id}` also carries `expected_status` and `expected_hours_played`, the values the page loaded. The endpoint runs the `UPDATE` above. If it matches 0 rows, the endpoint checks whether the entry exists: if not, it returns 404 ("Game is not in this library"); if it does, it returns **409 Conflict** ("This entry was changed on another device. Reload to see the latest values.").
- `frontend/src/App.jsx`: the library page sends the loaded status and hours with each save. On a 409 it shows the message and reloads the library, so the user sees the current values and can save again.
- The schema is unchanged.

## Why we expected it to work

- **The check and the write are one statement.** MySQL takes an exclusive lock on the row while the `UPDATE` runs and holds it until commit. No other session can change the row between checking `hours_played = 14.4` and writing 16.4, so a stale save can never slip through.
- **A stale save is rejected, not applied.** The second device's save was computed from a value that is no longer in the row, so its conditions fail and nothing is overwritten. The user retries from the current value, so each play session is added on top of the previous one.
- **It works across separate requests.** In the app, the page load and the save are separate HTTP requests on separate database connections, so no database lock can be held from one to the other. The save request carries what the page loaded, so the check needs nothing from the earlier request.
- **It also protects `status`.** Both loaded values are checked, so a save from a stale page cannot undo a status change made on another device.

## The same interleaving with the fix

Same row as R11a (user 15, game 121129, starting at `playing`, 14.4 hours), same two sessions, same order as Run 1, with autocommit as in the application. Session B's retry (steps 5 and 6) is what the application does after a 409: reload, then save again from the current value.

| Step | Session A | Session B | Result |
|---|---|---|---|
| 1 | `SELECT status, hours_played FROM library_entry WHERE user_id = 15 AND game_id = 121129;` | | playing, 14.4 |
| 2 | | `SELECT status, hours_played FROM library_entry WHERE user_id = 15 AND game_id = 121129;` | playing, 14.4 |
| 3 | `UPDATE library_entry SET status = 'playing', hours_played = 16.4 WHERE user_id = 15 AND game_id = 121129 AND status = 'playing' AND hours_played = 14.4;` | | Rows matched: 1, Changed: 1 |
| 4 | | `UPDATE library_entry SET status = 'playing', hours_played = 17.4 WHERE user_id = 15 AND game_id = 121129 AND status = 'playing' AND hours_played = 14.4;` | **Rows matched: 0**, Changed: 0 (rejected) |
| 5 | | `SELECT status, hours_played FROM library_entry WHERE user_id = 15 AND game_id = 121129;` | playing, 16.4 |
| 6 | | `UPDATE library_entry SET status = 'playing', hours_played = 19.4 WHERE user_id = 15 AND game_id = 121129 AND status = 'playing' AND hours_played = 16.4;` | Rows matched: 1, Changed: 1 |
| 7 | `SELECT status, hours_played FROM library_entry WHERE user_id = 15 AND game_id = 121129;` | | **playing, 19.4** |

**Final row:** 19.4. **Correct row:** 19.4. Both play sessions are counted.

The values confirm the order. Session B's first read returned 14.4, so it came before Session A's write. Session B's first `UPDATE` matched 0 rows, so it came after Session A's write. Without the fix, that same `UPDATE` matched 1 row and overwrote 16.4 with 17.4 (R11a, Run 1).

## The same test in the application

We repeated the test in the app itself, with two browser windows open on the same user's library (`lazyfalcon1552`, SincereMen at `playing`, 14.4). Each window plays the part of one device. The status codes come from the backend's request log.

| Step | Window | Action | Result |
|---|---|---|---|
| 1 | 1 | Save 16.4 (loaded 14.4) | 200 |
| 2 | 2 | Save 17.4 (still showing 14.4) | **409**, message shown, row reloads to 16.4 |
| 3 | 2 | Save 19.4 (now showing 16.4) | 200, row is `playing`, 19.4 |
| 4 | 2 | Change status to `completed` and save | 200 |
| 5 | 1 | Save 20 hours (still showing `playing`, 16.4) | **409**, message shown, row reloads to `completed`, 19.4 |
| 6 | 1 | Save without changing anything | 200 |

Window 2 after step 2: the stale save was rejected and the row shows the value Window 1 saved.

![Window 2 after its stale save was rejected: SincereMen shows 16.4 and the conflict message](screenshots/hours-conflict-409.png)

Window 1 after step 5: the stale save was rejected, so it did not set the status back to `playing`.

![Window 1 after its stale save was rejected: SincereMen shows completed, 19.4 and the conflict message](screenshots/status-conflict-409.png)

## Why the result is now serializable

Session B's rejected save is an abort: it wrote nothing. Its retry is a new transaction, B′, that reads the value A committed. Only committed transactions appear in the serialization graph, so the history is

```
r_A(x) w_A(x) r_B′(x) w_B′(x)
```

with one edge, A → B′, and no cycle. It is equivalent to the serial order A then B′, which gives 19.4.

This is optimistic concurrency control (lecture 18, slide 32): sessions are not stopped from reading, a conflict is detected when writing, and the session that loses the conflict aborts and retries. The pessimistic alternative, two-phase locking, would lock the row before the read (`SELECT ... FOR UPDATE`, or the `SERIALIZABLE` isolation level). That gives the right answer in two `mysql` sessions, but it cannot protect the application: the lock would have to be held from the page load to the save, across two HTTP requests.

## Alternatives considered

| Fix | Why we did not choose it |
|---|---|
| `SELECT ... FOR UPDATE` in one transaction | Locks only last for one request. The application's read and write are in different requests, so the lock would not cover the read that matters. |
| `SET TRANSACTION ISOLATION LEVEL SERIALIZABLE` | Same problem as above. In two `mysql` sessions both reads take shared locks, both writes then wait on each other, and MySQL rolls one back as a deadlock, which the application would also need to retry. |
| Atomic increment, `SET hours_played = hours_played + ?` | Correct for hours, but the page would have to send "hours added" instead of the total, and it does not protect `status`. |
| A `version` column checked on every save | Also correct, and it catches a value that changes and then changes back. It needs a schema change. Checking the loaded `status` and `hours_played` needs no schema change and covers every field the save writes. |

## Cleanup

After the run, the row was restored to its production value:

```sql
UPDATE library_entry SET status = 'playing', hours_played = 14.4 WHERE user_id = 15 AND game_id = 121129;
```

The environment is the same as in [anomaly.md](anomaly.md#environment).
