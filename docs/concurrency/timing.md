# R11c: Timing the sessions, and many users on one row

The script is [scripts/concurrency_timing.py](../../scripts/concurrency_timing.py) and its output is [timing.out](timing.out). The environment is the same as in [anomaly.md](anomaly.md#environment).

## Method

The sessions are run by a script, not typed by hand, so that the times measure MySQL and not typing speed. In R11a, B's 9.76 s wait was how long it took to type `COMMIT` in Session A.

- Two connections, A and B, run on two threads and are forced into the R11a order: A reads, B reads, A writes, B writes. Both use the backend's connection settings (autocommit, matched-row counts).
- The row is SincereMen for user 15, reset to `playing`, 14.4 before every run and restored at the end. A adds 2 hours and B adds 3, so the correct final value is 19.4.
- In scenario 2, A keeps its transaction open for 200 ms after its write before committing. This stands in for the time between a write and its commit, so B's wait can be compared with a known number.
- Each scenario runs 21 times after one warm-up, and the table gives the median. A session's time is the time spent in its own statements, from its first read to its last commit. The hold, and the time a thread waits for the other thread to keep the order, are not counted.

## The three scenarios

| Scenario | A (ms) | B (ms) | B's first `UPDATE` (ms) | B's retries | Final value |
|---|---|---|---|---|---|
| 1. No fix, autocommit (R11a Run 1) | 5.1 | 5.1 | 4.5 | 0 | 17.4 in all 21 runs |
| 2. No fix, `BEGIN`/`COMMIT`, A holds 200 ms (R11a Run 2) | 6.7 | 210.7 | 205.3 | 0 | 17.4 in all 21 runs |
| 3. Optimistic check (R11b) | 5.4 | 6.2 | 0.5 | 1 | **19.4** in all 21 runs |

What we observed:

- **Scenario 1:** both sessions take about 5 ms, almost all of it the write and its commit. Neither waits. Every run loses A's 2 hours.
- **Scenario 2:** B's `UPDATE` blocks for 205 ms, the 200 ms that A holds its row lock plus A's commit. B then writes anyway and every run still loses A's 2 hours. The wait makes the sessions slower without making them correct.
- **Scenario 3:** B never waits. Its first `UPDATE` matches 0 rows and returns in 0.5 ms, since it writes nothing. B then re-reads and saves again. The retry costs B about 1 ms more than scenario 1, and every run ends at 19.4. The check does not avoid locks: B's conditional `UPDATE` still takes the row's exclusive lock. B never waits only because A's save is autocommitted, so A's lock is released as soon as it writes. If A held a transaction open as in scenario 2, B's conditional `UPDATE` would block just as long and only then match 0 rows. So the wait in scenario 2 comes from holding a transaction open, not from the missing check.

## Many users on one row

N clients each add 1 hour to the same row 10 times, all starting at once, so the correct final value is 14.4 + 10N. Each client reads the row and saves the value plus 1. With the optimistic check, a client whose save matches 0 rows reads again and retries straight away. The table gives the median of 5 runs.

| N | Saves | No fix: lost hours | No fix: total (ms) | Optimistic: lost hours | Optimistic: retries | Optimistic: total (ms) |
|---|---|---|---|---|---|---|
| 1 | 10 | 0 | 50 | 0 | 0 | 55 |
| 2 | 20 | 10 | 55 | 0 | 16 | 107 |
| 4 | 40 | 30 | 57 | 0 | 92 | 205 |
| 8 | 80 | 70 | 61 | 0 | 458 | 458 |
| 16 | 160 | 150 | 73 | 0 | 1,737 | 987 |

## What would happen with many users

**Who can conflict.** MySQL locks single rows, and each `library_entry` row belongs to one user. Two different users never touch the same row, so they can never conflict, however many are saving at once. Only one user saving the same game from several devices at the same time can conflict. That is rare, but possible, which is what R11a showed.

**Without the fix, updates are lost.** The more clients save the same row at once, the more updates are lost. With 2 clients, 10 of 20 hours were lost. With 16 clients, 150 of 160 were lost, so almost every save was overwritten. The no-fix runs stay fast (73 ms for 16 clients) only because they never check anything. They finish quickly by throwing work away. Wrapping the saves in transactions, as in scenario 2, would add waiting on top and still lose the same updates.

**With the optimistic check, nothing is lost, and the cost moves to retries.** No hour was lost at any N, and no client ever waited for a lock. The cost grows with contention instead:

- Only one of the clients that read the same value can win each round. The others match 0 rows and retry, so retries grow much faster than the number of clients: 16 retries for 2 clients, 1,737 for 16.
- The successful saves happen one after another, so the total time grows roughly in step with the number of saves (5 to 6 ms each), from 55 ms for 1 client to 987 ms for 16.
- Nothing guarantees that a particular client ever wins. Under constant contention, one device could keep losing and retrying (starvation).
- In the app a retry is not automatic. After a 409 the page reloads and the user has to save again. So under heavy contention, users would keep seeing the conflict message and re-entering their changes.

**Why the optimistic check suits this app.** Contention on one row needs one user saving the same game from many devices at the same moment. In practice that is at most a few devices, and rarely at the same time, so almost every save succeeds on the first try and costs nothing extra (scenario 3 adds about 1 ms only when there is a conflict). The heavy-contention rows of the table would only matter for data that many users write at once, such as a shared counter, and this app has none.
