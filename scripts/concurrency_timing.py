"""R11c: time the R11a/R11b sessions, then run many clients on one row.

Run from the repository root, with the production database loaded and Docker up:
    backend/.venv/bin/python scripts/concurrency_timing.py > docs/concurrency/timing.out

Part 1 replays the R11a interleaving (A reads, B reads, A writes, B writes) on the SincereMen
row of user 15, with two connections driven by two threads, in three scenarios:
  1. No fix, autocommit (R11a Run 1)
  2. No fix, BEGIN/COMMIT, A holds its transaction HOLD_S before committing (R11a Run 2)
  3. Optimistic check (R11b): B's first save matches 0 rows, so B re-reads and saves again
Each scenario runs RUNS times after one warm-up. A session's time is the time spent in its own
statements, from its first read to its last commit. The time a thread spends waiting for the
other thread (to force the order) and A's hold are not counted.

Part 2 runs N clients (N in CLIENTS) that each add 1 hour to the same row SAVES times, with no
fix and with the optimistic check, and reports the median of REPEATS runs.

The row is reset to playing, 14.4 before every run and restored at the end.
"""
import statistics
import threading
import time
from decimal import Decimal

import pymysql

USER_ID, GAME_ID = 15, 121129
START = Decimal("14.4")
RUNS = 21
HOLD_S = 0.200
CLIENTS = [1, 2, 4, 8, 16]
SAVES = 10
REPEATS = 5

SELECT = "SELECT status, hours_played FROM library_entry WHERE user_id = %s AND game_id = %s"
UPDATE_NO_FIX = """UPDATE library_entry SET status = %s, hours_played = %s
                   WHERE user_id = %s AND game_id = %s"""
UPDATE_FIX = """UPDATE library_entry SET status = %s, hours_played = %s
                WHERE user_id = %s AND game_id = %s AND status = %s AND hours_played = %s"""


def connect():
    # Same settings as backend/main.py: autocommit, and rowcount counts matched rows.
    return pymysql.connect(host="127.0.0.1", user="cs348_app", password="cs348_pass",
                           database="cs348", autocommit=True,
                           client_flag=pymysql.constants.CLIENT.FOUND_ROWS)


def reset(conn):
    with conn.cursor() as cur:
        cur.execute("UPDATE library_entry SET status = 'playing', hours_played = %s "
                    "WHERE user_id = %s AND game_id = %s", (START, USER_ID, GAME_ID))


def read_row(conn):
    with conn.cursor() as cur:
        cur.execute(SELECT, (USER_ID, GAME_ID))
        return cur.fetchone()


class Session:
    """One connection. Adds up the time spent in its own statements."""

    def __init__(self):
        self.conn = connect()
        self.time = 0.0

    def run(self, sql, args=()):
        start = time.perf_counter()
        with self.conn.cursor() as cur:
            cur.execute(sql, args)
            rows = cur.fetchall()
            count = cur.rowcount
        elapsed = time.perf_counter() - start
        self.time += elapsed
        return rows, count, elapsed


# ---------- Part 1: the three scenarios ----------

def one_run(scenario):
    """Runs A and B once in the R11a order. Returns A's time, B's time, B's wait on its
    first UPDATE, B's retries and the final hours."""
    a, b = Session(), Session()
    reset(a.conn)
    a_read, b_read, a_wrote = threading.Event(), threading.Event(), threading.Event()
    out = {}

    def session_a():
        if scenario == 2:
            a.run("BEGIN")
        (status, hours), = a.run(SELECT, (USER_ID, GAME_ID))[0]
        a_read.set()
        b_read.wait()
        if scenario == 3:
            a.run(UPDATE_FIX, (status, hours + 2, USER_ID, GAME_ID, status, hours))
        else:
            a.run(UPDATE_NO_FIX, (status, hours + 2, USER_ID, GAME_ID))
        a_wrote.set()
        if scenario == 2:
            time.sleep(HOLD_S)  # A keeps its transaction (and its row lock) open
            a.run("COMMIT")

    def session_b():
        a_read.wait()
        if scenario == 2:
            b.run("BEGIN")
        (status, hours), = b.run(SELECT, (USER_ID, GAME_ID))[0]
        b_read.set()
        a_wrote.wait()
        retries = 0
        if scenario == 3:
            _, count, wait = b.run(UPDATE_FIX, (status, hours + 3, USER_ID, GAME_ID, status, hours))
            while count == 0:  # 409 in the app: reload, then save again
                retries += 1
                (status, hours), = b.run(SELECT, (USER_ID, GAME_ID))[0]
                _, count, _ = b.run(UPDATE_FIX, (status, hours + 3, USER_ID, GAME_ID, status, hours))
        else:
            _, _, wait = b.run(UPDATE_NO_FIX, (status, hours + 3, USER_ID, GAME_ID))
        if scenario == 2:
            b.run("COMMIT")
        out["wait"], out["retries"] = wait, retries

    threads = [threading.Thread(target=session_a), threading.Thread(target=session_b)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    final = read_row(a.conn)[1]
    a.conn.close()
    b.conn.close()
    return a.time, b.time, out["wait"], out["retries"], final


def part1():
    names = {1: "1. No fix, autocommit",
             2: f"2. No fix, BEGIN/COMMIT, A holds {HOLD_S * 1000:.0f} ms",
             3: "3. Optimistic check"}
    print(f"Part 1: A adds 2 hours, B adds 3, starting at {START}. Correct final value: "
          f"{START + 5}. {RUNS} runs per scenario after one warm-up. Times in ms.\n")
    print(f"{'Scenario':<38} {'A median':>9} {'B median':>9} {'B first UPDATE':>15} "
          f"{'B retries':>10} {'Final values':>14}")
    for scenario in (1, 2, 3):
        one_run(scenario)  # warm-up
        runs = [one_run(scenario) for _ in range(RUNS)]
        a_ms = statistics.median(r[0] for r in runs) * 1000
        b_ms = statistics.median(r[1] for r in runs) * 1000
        wait_ms = statistics.median(r[2] for r in runs) * 1000
        retries = statistics.median(r[3] for r in runs)
        finals = sorted({str(r[4]) for r in runs})
        print(f"{names[scenario]:<38} {a_ms:>9.3f} {b_ms:>9.3f} {wait_ms:>15.3f} "
              f"{retries:>10g} {', '.join(finals):>14}")
    print()


# ---------- Part 2: many clients on one row ----------

def many(n, fix):
    """n clients each add 1 hour SAVES times. Returns lost hours, retries and total ms."""
    conns = [connect() for _ in range(n)]
    reset(conns[0])
    start_line = threading.Barrier(n)
    retries = [0] * n

    def client(i):
        conn = conns[i]
        start_line.wait()
        for _ in range(SAVES):
            while True:
                status, hours = read_row(conn)
                with conn.cursor() as cur:
                    if fix:
                        cur.execute(UPDATE_FIX, (status, hours + 1, USER_ID, GAME_ID, status, hours))
                    else:
                        cur.execute(UPDATE_NO_FIX, (status, hours + 1, USER_ID, GAME_ID))
                    if cur.rowcount == 1:
                        break
                retries[i] += 1  # 0 rows matched: another client saved first

    threads = [threading.Thread(target=client, args=(i,)) for i in range(n)]
    start = time.perf_counter()
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    total_ms = (time.perf_counter() - start) * 1000
    final = read_row(conns[0])[1]
    for c in conns:
        c.close()
    lost = START + n * SAVES - final
    return lost, sum(retries), total_ms


def part2():
    print(f"Part 2: N clients each add 1 hour to the same row {SAVES} times, all starting at "
          f"once. Correct final value: {START} + {SAVES}N. Median of {REPEATS} runs.\n")
    print(f"{'N':>3} {'Saves':>6} | {'No fix: lost hours':>19} {'total ms':>9} | "
          f"{'Optimistic: lost hours':>23} {'retries':>8} {'total ms':>9}")
    for n in CLIENTS:
        row = []
        for fix in (False, True):
            runs = [many(n, fix) for _ in range(REPEATS)]
            row.append((statistics.median(r[0] for r in runs),
                        statistics.median(r[1] for r in runs),
                        statistics.median(r[2] for r in runs)))
        (nl, _, nt), (fl, fr, ft) = row
        print(f"{n:>3} {n * SAVES:>6} | {nl:>19} {nt:>9.1f} | {fl:>23} {fr:>8g} {ft:>9.1f}")
    print()


def main():
    conn = connect()
    with conn.cursor() as cur:
        cur.execute("SELECT VERSION(), @@transaction_isolation")
        version, isolation = cur.fetchone()
    print(f"MySQL {version}, isolation {isolation}, row: user {USER_ID}, game {GAME_ID}\n")
    try:
        part1()
        part2()
    finally:
        reset(conn)
        print(f"Row restored: {read_row(conn)}")
        conn.close()


if __name__ == "__main__":
    main()
