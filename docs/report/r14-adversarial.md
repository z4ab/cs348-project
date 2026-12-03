# R14. Adversarial Testing of SQL Queries

For this section, we chose Features 4 and 1 to test how common SQL mistakes can affect the results of our queries. For each feature, we created a small dataset and compared the results of our correct query with an intentionally incorrect version.

We used temporary tables so that we could test these cases without modifying our actual database.

The queries can be found in `sql/test-edge.sql`, and the corresponding output is in `sql/test-edge.out`.

---

## Pair 1: Feature 4 (Top-rated games by genre)

### Final query

This matches the app’s Feature 4 endpoint: filter by `genre_id`, return `game_id`, and do not join the `genre` table.

```sql
SELECT g.game_id, g.title,
       ROUND(AVG(r.score), 2) AS average_rating,
       COUNT(r.score) AS rating_count
FROM game g
  JOIN game_genre gg ON g.game_id = gg.game_id
  JOIN review r ON g.game_id = r.game_id
WHERE gg.genre_id = 10
  AND r.score IS NOT NULL
GROUP BY g.game_id, g.title
ORDER BY average_rating DESC, rating_count DESC, g.title, g.game_id
LIMIT 10;
```

### Incorrect query

For the incorrect version, we removed the `score IS NOT NULL` condition and replaced `COUNT(r.score)` with `COUNT(*)`.

```sql
SELECT g.game_id, g.title,
       ROUND(AVG(r.score), 2) AS average_rating,
       COUNT(*) AS rating_count
FROM game g
  JOIN game_genre gg ON g.game_id = gg.game_id
  JOIN review r ON g.game_id = r.game_id
WHERE gg.genre_id = 10
GROUP BY g.game_id, g.title
ORDER BY average_rating DESC, rating_count DESC, g.title, g.game_id
LIMIT 10;
```

This is a possible mistake because we might assume that every review contains a rating. However, our application also allows users to leave reviews without giving a score.

### Test instance (9 rows)

For this test, we created two games that belong to the same genre and have the same average rating. The difference is that one of the games has a review without a score.

| Table | Rows |
|---|---|
| game | Twin Peak (1), Lone Peak (2) |
| genre | Shooter (10) |
| game_genre | Both games belong to Shooter |
| review | Twin Peak: two scores of 10. Lone Peak: one score of 10 and one text-only review with a NULL score. |

### Correct output

| game_id | title | average_rating | rating_count |
|---|---|---|---|
| 1 | Twin Peak | 10.00 | 2 |
| 2 | Lone Peak | 10.00 | 1 |

### Incorrect output

| game_id | title | average_rating | rating_count |
|---|---|---|---|
| 2 | Lone Peak | 10.00 | 2 |
| 1 | Twin Peak | 10.00 | 2 |

### Why the incorrect query fails

As discussed in class, `COUNT(*)` counts all rows, whereas `COUNT(score)` only counts rows where the score is not NULL.

In this case, the incorrect query counts Lone Peak's text-only review as a rating even though it does not have a score. The average rating stays the same because `AVG()` ignores NULL values.

This also affects the ranking. Both games now have the same average rating and rating count, so Lone Peak appears first based on alphabetical order. However, Twin Peak should appear first because it has more actual ratings.

---

## Pair 2: Feature 1 (Search by title)

### Final query

For this feature, we want to return one row for each game and platform combination. The app's query (`backend/main.py`) also has optional platform and genre filters and `LIMIT/OFFSET` paging. This test shows it with both filters unset, which is the case where the join bug appears.

```sql
SELECT g.game_id, g.title, p.name AS platform, gp.release_date
FROM game g
  JOIN game_platform gp ON g.game_id = gp.game_id
  JOIN platform p ON gp.platform_id = p.platform_id
WHERE g.title LIKE '%Echo%'
ORDER BY g.title, g.game_id, gp.release_date, platform;
```

### Incorrect query

For the incorrect version, we added an extra join with the `game_genre` table.

```sql
SELECT g.game_id, g.title, p.name AS platform, gp.release_date
FROM game g
  JOIN game_platform gp ON g.game_id = gp.game_id
  JOIN platform p ON gp.platform_id = p.platform_id
  JOIN game_genre gg ON g.game_id = gg.game_id
WHERE g.title LIKE '%Echo%'
ORDER BY g.title, g.game_id, gp.release_date, platform;
```

This mistake could occur when the optional genre filter is written as a join instead of `EXISTS`. When no genre is chosen, the join has no genre condition, so it matches every genre the game belongs to.

### Test instance (9 rows)

For this test, we created one game that is available on two platforms and belongs to two genres. We wanted to see how joining the genre table would affect the results.

| Table | Rows |
|---|---|
| game | Echo Drift (100) |
| platform | PC, PlayStation 5 |
| genre | Adventure, Puzzle |
| game_platform | Echo Drift on both platforms |
| game_genre | Echo Drift belongs to both genres |

### Correct output

| game_id | title | platform | release_date |
|---|---|---|---|
| 100 | Echo Drift | PC | 2024-03-01 |
| 100 | Echo Drift | PlayStation 5 | 2024-06-15 |

### Incorrect output

| game_id | title | platform | release_date |
|---|---|---|---|
| 100 | Echo Drift | PC | 2024-03-01 |
| 100 | Echo Drift | PC | 2024-03-01 |
| 100 | Echo Drift | PlayStation 5 | 2024-06-15 |
| 100 | Echo Drift | PlayStation 5 | 2024-06-15 |

### Why the incorrect query fails

The additional join causes each platform to match with both genres associated with the game.

Since Echo Drift has two platforms and two genres, the query returns 2 × 2 = 4 rows instead of 2. The genre is not included in the SELECT statement, so each platform appears twice in the output.

A join restricted to one chosen genre would not duplicate rows, because `(game_id, genre_id)` is the primary key of `game_genre`. Since the genre filter is optional, the app uses `EXISTS`, which checks genre membership without changing the number of rows.
