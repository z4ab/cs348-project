-- R14: Adversarial SQL tests
-- I'm using Features 4 and 1 to show how queries that seem
-- correct can return incorrect results for certain edge cases.
-- I'm using temporary tables so we don't modify our actual cs348 tables.
--
-- Run from the repository root:
-- docker compose exec -T mysql mysql -t -u cs348_app -pcs348_pass cs348 < sql/test-edge.sql > sql/test-edge.out


-- ============================================================
-- Feature 4: Top-rated games by genre
-- Testing NULL handling
-- ============================================================

-- First, I'm dropping any existing temporary tables
-- so that we can run this test more than once.

DROP TEMPORARY TABLE IF EXISTS edge_review;
DROP TEMPORARY TABLE IF EXISTS edge_game_genre;
DROP TEMPORARY TABLE IF EXISTS edge_genre;
DROP TEMPORARY TABLE IF EXISTS edge_game;

CREATE TEMPORARY TABLE edge_game (
  game_id INT NOT NULL PRIMARY KEY,
  title   VARCHAR(255) NOT NULL
);

CREATE TEMPORARY TABLE edge_genre (
  genre_id INT NOT NULL PRIMARY KEY,
  name     VARCHAR(100) NOT NULL
);

CREATE TEMPORARY TABLE edge_game_genre (
  game_id  INT NOT NULL,
  genre_id INT NOT NULL,
  PRIMARY KEY (game_id, genre_id)
);

CREATE TEMPORARY TABLE edge_review (
  user_id INT NOT NULL,
  game_id INT NOT NULL,
  score   TINYINT,
  body    VARCHAR(2000),
  PRIMARY KEY (user_id, game_id)
);

-- I'm creating two games that belong to the same genre
-- so we can compare their ratings.

INSERT INTO edge_game (game_id, title) VALUES
  (1, 'Twin Peak'),
  (2, 'Lone Peak');

INSERT INTO edge_genre (genre_id, name) VALUES
  (10, 'Shooter');

INSERT INTO edge_game_genre (game_id, genre_id) VALUES
  (1, 10),
  (2, 10);

-- Both games have the same average rating, but Twin Peak
-- has two scored reviews while Lone Peak only has one.
-- The second review for Lone Peak is a text-only review.

INSERT INTO edge_review (user_id, game_id, score, body) VALUES
  (1, 1, 10, NULL),
  (2, 1, 10, NULL),
  (1, 2, 10, NULL),
  (2, 2, NULL, 'Fun but unfinished.');

-- Display the test data before running both queries.

SELECT 'Feature 4 instance: games, genres, reviews' AS test;
SELECT * FROM edge_game ORDER BY game_id;
SELECT * FROM edge_genre;
SELECT * FROM edge_game_genre ORDER BY game_id;
SELECT * FROM edge_review ORDER BY game_id, user_id;

-- Correct query (matches the app: filter by genre_id, select game_id):
-- We only want to count reviews that actually have a score.
-- This is why I'm filtering out NULL scores and using COUNT(score).
-- Twin Peak should appear first because it has more actual ratings.

SELECT 'Feature 4 correct: COUNT(score) and score IS NOT NULL' AS test;

SELECT g.game_id, g.title,
       ROUND(AVG(r.score), 2) AS average_rating,
       COUNT(r.score) AS rating_count
FROM edge_game g
  JOIN edge_game_genre gg ON g.game_id = gg.game_id
  JOIN edge_review r ON g.game_id = r.game_id
WHERE gg.genre_id = 10
  AND r.score IS NOT NULL
GROUP BY g.game_id, g.title
ORDER BY average_rating DESC, rating_count DESC, g.title, g.game_id
LIMIT 10;

-- Incorrect query:
-- Here I'm removing the NULL filter and using COUNT(*) instead.
-- This means that reviews without a score are also counted.
-- AVG still ignores NULL values, but the rating count is now wrong.
-- Lone Peak appears first because both games now have the same
-- rating count and the next tiebreaker is the title.

SELECT 'Feature 4 incorrect: COUNT(*) and no score IS NOT NULL filter' AS test;

SELECT g.game_id, g.title,
       ROUND(AVG(r.score), 2) AS average_rating,
       COUNT(*) AS rating_count
FROM edge_game g
  JOIN edge_game_genre gg ON g.game_id = gg.game_id
  JOIN edge_review r ON g.game_id = r.game_id
WHERE gg.genre_id = 10
GROUP BY g.game_id, g.title
ORDER BY average_rating DESC, rating_count DESC, g.title, g.game_id
LIMIT 10;

-- Now that we're done with Feature 4, I'm removing
-- the temporary tables before moving on to Feature 1.

DROP TEMPORARY TABLE IF EXISTS edge_review;
DROP TEMPORARY TABLE IF EXISTS edge_game_genre;
DROP TEMPORARY TABLE IF EXISTS edge_genre;
DROP TEMPORARY TABLE IF EXISTS edge_game;


-- ============================================================
-- Feature 1: Search by title
-- Testing join multiplicity
-- ============================================================

-- For this feature, we want one row for each game and platform
-- combination without introducing any duplicate rows.

DROP TEMPORARY TABLE IF EXISTS edge_game_genre;
DROP TEMPORARY TABLE IF EXISTS edge_game_platform;
DROP TEMPORARY TABLE IF EXISTS edge_genre;
DROP TEMPORARY TABLE IF EXISTS edge_platform;
DROP TEMPORARY TABLE IF EXISTS edge_game;

CREATE TEMPORARY TABLE edge_game (
  game_id INT NOT NULL PRIMARY KEY,
  title   VARCHAR(255) NOT NULL
);

CREATE TEMPORARY TABLE edge_platform (
  platform_id INT NOT NULL PRIMARY KEY,
  name        VARCHAR(100) NOT NULL
);

CREATE TEMPORARY TABLE edge_genre (
  genre_id INT NOT NULL PRIMARY KEY,
  name     VARCHAR(100) NOT NULL
);

CREATE TEMPORARY TABLE edge_game_platform (
  game_id      INT NOT NULL,
  platform_id  INT NOT NULL,
  release_date DATE,
  PRIMARY KEY (game_id, platform_id)
);

CREATE TEMPORARY TABLE edge_game_genre (
  game_id  INT NOT NULL,
  genre_id INT NOT NULL,
  PRIMARY KEY (game_id, genre_id)
);

-- Here I'm creating one game that belongs to two platforms
-- and two genres so we can see how an unnecessary join
-- can introduce duplicate rows.

INSERT INTO edge_game (game_id, title) VALUES
  (100, 'Echo Drift');

INSERT INTO edge_platform (platform_id, name) VALUES
  (1, 'PC'),
  (2, 'PlayStation 5');

INSERT INTO edge_genre (genre_id, name) VALUES
  (1, 'Adventure'),
  (2, 'Puzzle');

INSERT INTO edge_game_platform (game_id, platform_id, release_date) VALUES
  (100, 1, '2024-03-01'),
  (100, 2, '2024-06-15');

INSERT INTO edge_game_genre (game_id, genre_id) VALUES
  (100, 1),
  (100, 2);

-- Display the test data before running both queries.

SELECT 'Feature 1 instance: one game, two platforms, two genres' AS test;
SELECT * FROM edge_game;
SELECT * FROM edge_platform ORDER BY platform_id;
SELECT * FROM edge_genre ORDER BY genre_id;
SELECT * FROM edge_game_platform ORDER BY platform_id;
SELECT * FROM edge_game_genre ORDER BY genre_id;

-- Correct query:
-- Since we're only searching by title and returning platform
-- information, we don't need to join the genre table.
-- We should get two rows back, one for each platform.

SELECT 'Feature 1 correct: platform join only' AS test;

SELECT g.game_id, g.title, p.name AS platform, gp.release_date
FROM edge_game g
  JOIN edge_game_platform gp ON g.game_id = gp.game_id
  JOIN edge_platform p ON gp.platform_id = p.platform_id
WHERE g.title LIKE '%Echo%'
ORDER BY g.title, g.game_id, gp.release_date, platform;

-- Incorrect query:
-- Here I'm adding an unnecessary join with game_genre.
-- Since the game belongs to two genres, each platform
-- matches with both genres.
-- This gives us four rows instead of the expected two.

SELECT 'Feature 1 incorrect: also JOIN game_genre (multiplies by genres)' AS test;

SELECT g.game_id, g.title, p.name AS platform, gp.release_date
FROM edge_game g
  JOIN edge_game_platform gp ON g.game_id = gp.game_id
  JOIN edge_platform p ON gp.platform_id = p.platform_id
  JOIN edge_game_genre gg ON g.game_id = gg.game_id
WHERE g.title LIKE '%Echo%'
ORDER BY g.title, g.game_id, gp.release_date, platform;

-- Finally, I'm removing the remaining temporary tables
-- so we don't leave any test data behind.

DROP TEMPORARY TABLE IF EXISTS edge_game_genre;
DROP TEMPORARY TABLE IF EXISTS edge_game_platform;
DROP TEMPORARY TABLE IF EXISTS edge_genre;
DROP TEMPORARY TABLE IF EXISTS edge_platform;
DROP TEMPORARY TABLE IF EXISTS edge_game;
