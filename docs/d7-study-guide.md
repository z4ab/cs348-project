# D7 Study Guide (Individual Question Period)

I put together this guide so we can all have a better understanding of each feature before the demo.

For each feature, we'll go over:

- What the query does
- Why we wrote it that way
- Which tables we use and why we need them

I've also included our concurrency fix (R11), some of our database design decisions (R5d), and possible questions the TA might ask.

Repo: https://github.com/z4ab/cs348-project

---

## Understanding our schema (11 tables)

| Table           | Why we need it                                                                               |
| --------------- | -------------------------------------------------------------------------------------------- |
| `game`          | Stores general information about each game, including optional Steam information.            |
| `platform`      | Stores the different gaming platforms.                                                       |
| `genre`         | Stores the different game genres.                                                            |
| `company`       | Stores information about developers and publishers.                                          |
| `game_platform` | Connects games to platforms and stores the release date for each platform.                   |
| `game_genre`    | Allows a game to belong to multiple genres.                                                  |
| `game_company`  | Connects games to companies and identifies whether they are developers, publishers, or both. |
| `app_user`      | Stores our application users. Each user has a unique username.                               |
| `user_platform` | Keeps track of which platforms a user owns.                                                  |
| `library_entry` | Stores the games a user is tracking, their status, and hours played.                         |
| `review`        | Stores a user's score and/or written review for a game.                                      |

### Understanding the keys

Our main entity tables have their own IDs as primary keys.

For relationship tables, we use composite primary keys because we need both IDs to uniquely identify a relationship.

For example, `library_entry` and `review` both use `(user_id, game_id)` as their primary key. This means a user can only have one library entry and one review for the same game.

---

## Feature 1: Search games by title, platform and genre

### What does it do?

This feature allows users to search for games by title, with optional platform and genre filters.

We return the game ID, title, platform name and release date. Each page contains up to 100 results.

### Why did we write it this way?

- We join `game`, `game_platform` and `platform` because a game can be released on different platforms at different times.
- We want one row for each game and platform combination.
- We use `EXISTS` for genre filtering instead of directly joining `game_genre`. The genre filter is optional, and when no genre is chosen a join would match every genre of the game and repeat each row. `EXISTS` checks membership without adding extra rows.
- We use `ORDER BY`, `LIMIT` and `OFFSET` to make pagination consistent.
- We fetch 101 rows instead of 100 so we can determine whether there is another page.

One thing to remember here is that joining multiple many-to-many tables can introduce duplicate rows. We demonstrated this in our R14 test.

### Tables used

- `game`: gets the title and game ID.
- `game_platform`: gets the platforms and their release dates.
- `platform`: gets the platform name.
- `game_genre`: checks whether a game belongs to the selected genre.

### Where to find the code

- Backend: `GET /api/search` in `backend/main.py`
- Frontend: `Search` in `frontend/src/App.jsx`

---

## Feature 2: Upcoming releases

### What does it do?

This feature shows upcoming game releases.

If a user is selected, we only show upcoming releases on platforms they own. We also exclude games that are already in their library.

If no user is selected, we show upcoming releases across all platforms, including games with an unknown release date.

### Why did we write it this way?

- When a user is selected, we start with `user_platform` because we only care about the platforms that user owns.
- We use `NOT EXISTS` to check that the game is not already in their library.
- We compare the release date with `CURDATE()` to find games releasing after today.
- When showing all platforms, we use `release_date IS NULL` in the `ORDER BY` statement so games without a release date (TBA) appear last.
- We use the same pagination approach as Feature 1.

The index on `(platform_id, release_date)` helps MySQL find releases for a particular platform and date range more efficiently.

### Tables used

- `user_platform`: finds the platforms owned by the user.
- `platform`: gets the platform name.
- `game_platform`: gets the release dates.
- `game`: gets the game information.
- `library_entry`: checks whether the game is already in the user's library.

Our SQL tests also use `app_user` to find a user's ID from their username.

### Where to find the code

- Backend: `GET /api/upcoming`
- Frontend: `Upcoming`
- Index: `idx_gp_platform_date`

---

## Feature 3: Personal library

### What does it do?

This feature allows a user to:

- View the games in their library.
- Add a new game to their library.
- Update the status and hours played for a game.

When viewing the library, the most recently added games appear first.

### Why did we write it this way?

- We store the status and hours played in `library_entry` instead of `game` because different users can have different progress for the same game.
- The composite primary key `(user_id, game_id)` prevents a user from adding the same game twice.
- We use an `ENUM` for status to restrict it to valid values.
- Hours played cannot be negative.
- Our UPDATE sets the total number of hours rather than adding hours to the existing value because this is what the frontend sends.

We also added an optimistic concurrency check to prevent users from accidentally overwriting changes made on another device. This is explained in the R11 section below.

### Tables used

- `library_entry`: stores and updates the user's library information.
- `game`: gets the game title and identifies the game.

`app_user` is not read by these queries. `library_entry.user_id` references it as a foreign key.

### Where to find the code

- Backend: `GET/POST /api/users/{id}/library`
- Backend: `PUT /api/users/{id}/library/{game_id}`
- Frontend: `Library`

---

## Feature 4: Top-rated games by genre

### What does it do?

This feature returns the top 10 rated games within a selected genre.

We rank the games based on:

1. Highest average rating.
2. Highest number of ratings.
3. Title in alphabetical order.
4. Game ID.

### Why did we write it this way?

- We join `game` with `game_genre` to find games within the selected genre.
- We join `review` to access the review scores.
- We use `WHERE r.score IS NOT NULL` because users can leave written reviews without giving a rating.
- We use `AVG(r.score)` to calculate the average rating.
- We use `COUNT(r.score)` to count the actual ratings.
- We group by `game_id` and `title` because we want one result per game.
- We use additional sorting conditions so the results are consistent when games have the same average rating.

As we learned in class, `COUNT(*)` counts all rows, including rows with NULL values. However, `COUNT(score)` only counts rows where the score is not NULL.

We demonstrated why this matters in our R14 test. Counting a text-only review as a rating can give us the wrong rating count and change the ranking.

The index on `(game_id, score)` helps MySQL access the scores needed for the aggregate calculations.

### Tables used

- `game`: gets the game ID and title.
- `game_genre`: identifies games within the selected genre.
- `review`: gets the scores used to calculate the average and rating count.

### Where to find the code

- Backend: `GET /api/genre/{genre_id}/top`
- Frontend: `Rankings`
- Index: `idx_review_game_score`

---

## Feature 5: Read, write and edit reviews

### What does it do?

This feature allows users to view reviews for a game and create or edit their own review.

When viewing reviews, we return the username, score, review text and date. The most recent reviews appear first.

A user can leave a score, a written review, or both.

### Why did we write it this way?

- We keep reviews separate from library entries because we don't want users to have to add a game to their library before reviewing it.
- We use `(user_id, game_id)` as the primary key so a user can only have one review per game.
- We use `INSERT ... ON DUPLICATE KEY UPDATE` so we can handle creating and editing a review using the same SQL statement.
- If a review already exists, we update it. Otherwise, we insert a new review.
- We update `created_at` whenever a review is saved.
- Scores must be between 1 and 10.
- The score and review text cannot both be NULL.

We also validate the input in the backend so we can return a 400 error for invalid input before attempting to save it to the database.

### Tables used

- `review`: stores the score and review text.
- `app_user`: gets the username and identifies the reviewer.
- `game`: ensures the review belongs to an existing game.

### Where to find the code

- Backend: `GET /api/games/{game_id}/reviews`
- Backend: `PUT /api/users/{user_id}/reviews/{game_id}`
- Frontend: `Reviews`

---

## R11: Concurrency and the lost update problem

### What was the problem?

Imagine a user has the same library open on two different devices.

Both devices initially load 14.4 hours played.

- Device A adds 2 hours and saves 16.4.
- Device B adds 3 hours based on the original 14.4 hours and saves 17.4.

Without our concurrency fix, the database ends up storing 17.4 hours instead of 19.4 hours if both additions were intended.

Device B overwrote the changes made by Device A because it was working with an older value.

This is known as a lost update.

### How did we fix it?

We added an optimistic concurrency check to our UPDATE statement.

Instead of only checking the primary key, we also check that the status and hours played still match the values that the frontend originally loaded.

```sql
UPDATE library_entry
SET status = ?, hours_played = ?
WHERE user_id = ? AND game_id = ?
  AND status = ? AND hours_played = ?;
```

The last two conditions represent the original values that the frontend loaded.

If another device changes the row before we save, the expected values no longer match, so the UPDATE does not update the row.

If no row matches, the backend checks whether the library entry still exists:

- If it exists, we return a 409 error and ask the user to reload.
- If it no longer exists, we return a 404 error.

The check and update happen within the same SQL statement under the row's exclusive lock.

### Why didn't we just use a long transaction?

The initial HTTP request that loads the library and the request that saves the changes use different database connections.

Since we use `autocommit=True`, we cannot keep a transaction or row lock open between these two requests.

Instead, we send the original values along with the new values when the user saves.

### Tables used

Only `library_entry` is involved in this fix. We did not need to change our schema.

### Where to find more information

- `docs/concurrency/anomaly.md`
- `docs/concurrency/fix.md`
- `docs/concurrency/timing.md`

---

## R5d: Understanding our design decisions

### 1. Why did we separate reviews from library entries?

We didn't want users to be required to add a game to their library before they could review it.

If we stored reviews in `library_entry`, users would need a library entry before they could leave a review.

Keeping reviews separate also allows Feature 4 to work directly with the review table instead of going through library entries.

### 2. Why do we have one game_company table instead of separate developer and publisher tables?

A company can be both the developer and publisher of the same game.

Instead of storing this relationship twice, we store it once and use `is_developer` and `is_publisher` to identify the company's roles.

We also have a CHECK constraint to make sure at least one of these flags is true.

```sql
CHECK (is_developer OR is_publisher)
```

### 3. Why did we filter our production data?

Our schema assumes that every game has at least one genre, developer and publisher.

However, when we collected the IGDB data, we found that many games did not satisfy these assumptions.

For example:

- 24,022 games had no genre.
- 128,122 games had no developer.

We filtered out games that did not satisfy our assumptions, which left us with 117,660 games.

After filtering, our assumption tests showed zero violations.

The results are in `sql/assumptions-production*.out`.

### 4. Why can the Steam owner bounds be NULL?

Not every game with a Steam ID has an estimated number of owners.

We allow both owner bounds to be NULL when this information is unavailable.

However, we don't want a game to have a lower bound without an upper bound, or the other way around.

We enforce this using:

```sql
CHECK (
    (steam_owners_low IS NULL) =
    (steam_owners_high IS NULL)
)
```

---

## Possible questions the TA might ask

### Feature 1

**Why do we use EXISTS instead of joining game_genre?**

Because the genre filter is optional. When no genre is chosen, a join to `game_genre` has no genre condition, so a game in two genres appears twice for each platform. With one genre chosen, a join would not duplicate rows because `(game_id, genre_id)` is the primary key. EXISTS only checks whether a matching genre exists, so it is correct in both cases.

**Why is release_date stored in game_platform instead of game?**

Because the same game can have different release dates depending on the platform.

**Why do we fetch 101 rows if we only display 100?**

The extra row tells us whether there is another page of results.

### Feature 2

**Why do we use NOT EXISTS?**

To make sure we don't recommend games that are already in the user's library.

**Why do games with NULL release dates appear last?**

We use `release_date IS NULL` in our ORDER BY statement. Non-NULL dates evaluate to 0 and NULL dates evaluate to 1, so known dates appear first.

### Feature 3

**Why do we use a composite primary key for library_entry?**

Because a user can have multiple games and a game can belong to multiple users. We need both IDs to uniquely identify a library entry.

### Feature 4

**What is the difference between COUNT(\*) and COUNT(score)?**

COUNT(\*) counts all rows. COUNT(score) only counts rows where score is not NULL.

**Why do we still use COUNT(score) if we already filter out NULL scores?**

After filtering out NULL scores, both would give the same count. However, COUNT(score) makes it clear that we are specifically counting ratings.

**Why do we group by game_id instead of just title?**

Because different games can have the same title. We use game_id to make sure they are treated as separate games.

### Feature 5

**Why do we use INSERT ... ON DUPLICATE KEY UPDATE?**

Because the composite primary key lets us determine whether the user already has a review for that game. We can handle both inserting and updating in one SQL statement.

**Why are reviews stored separately from library entries?**

Because users should be able to review a game without having to add it to their library.

### R11

**What does a 409 error mean when saving a library entry?**

It means the entry still exists, but its status or hours played no longer match the values the frontend originally loaded.

When adding a game (`POST /api/users/{id}/library`), 409 instead means the game is already in this library.

**What is an optimistic concurrency check?**

We allow users to work without holding a lock while they edit. When they save, we check whether the original values have changed before applying the update.

**How does our fix prevent a lost update?**

The second update will fail if another request has already changed the original values. This prevents a stale request from overwriting the newer changes.
