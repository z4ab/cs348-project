import { AppShell } from '@astryxdesign/core/AppShell'
import { Avatar } from '@astryxdesign/core/Avatar'
import { Badge } from '@astryxdesign/core/Badge'
import { Banner } from '@astryxdesign/core/Banner'
import { Button } from '@astryxdesign/core/Button'
import { Divider } from '@astryxdesign/core/Divider'
import { Drawer } from '@astryxdesign/core/Drawer'
import { EmptyState } from '@astryxdesign/core/EmptyState'
import { Heading } from '@astryxdesign/core/Heading'
import { HStack } from '@astryxdesign/core/HStack'
import { Icon } from '@astryxdesign/core/Icon'
import { Layout, LayoutContent, LayoutHeader } from '@astryxdesign/core/Layout'
import { Link } from '@astryxdesign/core/Link'
import { NumberInput } from '@astryxdesign/core/NumberInput'
import { Section } from '@astryxdesign/core/Section'
import { Selector } from '@astryxdesign/core/Selector'
import { SideNav, SideNavHeading, SideNavItem, SideNavSection } from '@astryxdesign/core/SideNav'
import { Tab, TabList } from '@astryxdesign/core/TabList'
import { Table } from '@astryxdesign/core/Table'
import { Text } from '@astryxdesign/core/Text'
import { TextArea } from '@astryxdesign/core/TextArea'
import { TextInput } from '@astryxdesign/core/TextInput'
import { Typeahead } from '@astryxdesign/core/Typeahead'
import { VStack } from '@astryxdesign/core/VStack'
import { CalendarClock, Compass, Gamepad2, Library, Plus, Trophy } from 'lucide-react'
import { useEffect, useState } from 'react'

const getJson = (url) => fetch(url).then((r) => {
  if (!r.ok) throw new Error(`${url}: ${r.status} ${r.statusText}`)
  return r.json()
})

// Sends a JSON request and returns the error message to show, or '' on success.
async function send(method, url, body) {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  if (res.ok) return ''
  const detail = await res.json().then((b) => b.detail, () => res.statusText)
  return typeof detail === 'string' ? detail : 'Invalid input'
}

// Runs load() when deps change and passes its result to set, ignoring results that
// arrive after deps changed again.
function useLoad(load, set, deps) {
  useEffect(() => {
    let stale = false
    load()?.then((v) => { if (!stale) set(v) })
    return () => { stale = true }
  }, deps) // eslint-disable-line react-hooks/exhaustive-deps
}

const STATUSES = ['backlog', 'playing', 'completed']
const STATUS_BADGE = { backlog: 'neutral', playing: 'blue', completed: 'green' }
const capitalize = (s) => s[0].toUpperCase() + s.slice(1)

// Rows per page in Features 1 and 2. Matches PAGE_SIZE in backend/main.py.
const PAGE_SIZE = 100

// Typeahead sources for the pickers. Users match by username prefix, games by title.
const PICKER_LIMIT = 10
const apiSource = (url, toItem) => ({
  search: async (q) => {
    const rows = await getJson(`${url}?${new URLSearchParams({ q: q.trim(), limit: PICKER_LIMIT })}`)
    return rows.map(toItem)
  },
  bootstrap: () => [],
})
const userSource = apiSource('/api/users', (u) => ({ id: String(u.user_id), label: u.username, auxiliaryData: u }))
const gameLabel = (g) => (g.year ? `${g.title} (${g.year})` : g.title)
const gameSource = apiSource('/api/games', (g) => ({ id: String(g.game_id), label: gameLabel(g), auxiliaryData: g }))

function Page({ title, description, actions, children }) {
  return (
    <Layout
      header={
        <LayoutHeader hasDivider padding={6}>
          <HStack justify="between" align="center" gap={4} wrap="wrap">
            <VStack gap={1}>
              <Heading level={1}>{title}</Heading>
              {description && <Text color="secondary">{description}</Text>}
            </VStack>
            {actions}
          </HStack>
        </LayoutHeader>
      }
      content={<LayoutContent padding={6}><VStack gap={4}>{children}</VStack></LayoutContent>}
    />
  )
}

const ErrorBanner = ({ error }) => error && <Banner status="error" title={error} collapsible={false} />

const titleColumn = (onOpen) => ({
  key: 'title',
  header: 'Title',
  renderCell: (r) => <Link onClick={() => onOpen(r)}>{r.title}</Link>,
})

// One page of releases (Features 1 and 2) with previous/next controls.
function ReleaseTable({ releases, hasNext, page, setPage, onOpen, undated }) {
  const first = (page - 1) * PAGE_SIZE + 1
  return (
    <>
      <HStack justify="between" align="center">
        <Text color="secondary" hasTabularNumbers>
          {releases.length === 0 ? 'No releases' : `Releases ${first}–${first + releases.length - 1}`}
        </Text>
        <HStack gap={2}>
          <Button label="Previous" size="sm" isDisabled={page === 1} onClick={() => setPage(page - 1)} />
          <Button label="Next" size="sm" isDisabled={!hasNext} onClick={() => setPage(page + 1)} />
        </HStack>
      </HStack>
      <Table data={releases} idKey={(r) => `${r.game_id}|${r.platform}`} hasHover
        emptyState={<EmptyState title="No releases" description="Try other filters." isCompact />}
        columns={[
          titleColumn(onOpen),
          { key: 'platform', header: 'Platform' },
          { key: 'release_date', header: 'Release date', renderCell: (r) => <Text hasTabularNumbers>{r.release_date ?? undated}</Text> },
          {
            key: 'open', header: '', align: 'end', width: 64,
            renderCell: (r) => <Button label={`Add or review ${r.title}`} icon={<Icon icon={Plus} />} isIconOnly size="sm" variant="ghost" onClick={() => onOpen(r)} />,
          },
        ]} />
    </>
  )
}

// Feature 1: search games by title, platform and genre, one page of 100 releases at a time.
function Discover({ platforms, genres, onOpen }) {
  const [q, setQ] = useState('')
  const [platform, setPlatform] = useState(null)
  const [genre, setGenre] = useState(null)
  // filters holds the submitted search, so paging repeats the same search.
  const [filters, setFilters] = useState({ q: '' })
  const [page, setPage] = useState(1)
  const [res, setRes] = useState({ results: [], has_next: false })

  useLoad(() => {
    const params = new URLSearchParams({ q: filters.q, page })
    if (filters.platform) params.set('platform', filters.platform)
    if (filters.genre) params.set('genre', filters.genre)
    return getJson(`/api/search?${params}`)
  }, setRes, [filters, page])

  function search() {
    setFilters({ q, platform, genre })
    setPage(1)
  }

  const options = (rows, id) => rows.map((r) => ({ value: String(r[id]), label: r.name }))

  return (
    <Page title="Discover" description="Search every release by title, platform and genre.">
      <HStack gap={3} align="end" wrap="wrap">
        <TextInput label="Title" isLabelHidden placeholder="Search titles" startIcon="search" value={q} onChange={setQ} onEnter={search} hasClear width={320} />
        <Selector label="Platform" isLabelHidden placeholder="Any platform" options={options(platforms, 'platform_id')} value={platform} onChange={setPlatform} hasClear hasSearch width={220} />
        <Selector label="Genre" isLabelHidden placeholder="Any genre" options={options(genres, 'genre_id')} value={genre} onChange={setGenre} hasClear hasSearch width={220} />
        <Button label="Search" variant="primary" onClick={search} />
      </HStack>
      <ReleaseTable releases={res.results} hasNext={res.has_next} page={page} setPage={setPage} onOpen={onOpen} undated="-" />
    </Page>
  )
}

// Feature 2: upcoming releases, one page of 100 at a time.
// "All platforms" lists every upcoming release, with undated (TBA) ones last.
// "For you" lists releases on the chosen user's platforms, minus games already in their library.
function Upcoming({ user, version, onOpen }) {
  const [tab, setTab] = useState(user ? 'mine' : 'all')
  const [page, setPage] = useState(1)
  const [res, setRes] = useState({ results: [], has_next: false })
  const mine = tab === 'mine' && user

  useLoad(() => {
    if (tab === 'mine' && !user) return
    const params = new URLSearchParams({ page })
    if (mine) params.set('user_id', user.user_id)
    return getJson(`/api/upcoming?${params}`)
  }, setRes, [tab, user, page, version])

  return (
    <Page title="Upcoming releases"
      description={mine ? `On ${user.username}'s platforms, not in their library.` : 'On all platforms. Undated (TBA) releases are last.'}>
      <TabList value={tab} onChange={(t) => { setTab(t); setPage(1) }} hasDivider>
        <Tab value="mine" label="For you" />
        <Tab value="all" label="All platforms" />
      </TabList>
      {tab === 'mine' && !user
        ? <EmptyState title="Choose who you are" description="Pick a user in the side bar to see releases on their platforms." />
        : <ReleaseTable releases={res.results} hasNext={res.has_next} page={page} setPage={setPage} onOpen={onOpen} undated="TBA" />}
    </Page>
  )
}

// Feature 3: view a user's library and update entries in place. Adding a game goes
// through the game drawer.
function MyLibrary({ user, version, onChanged, onOpen }) {
  const [tab, setTab] = useState('all')
  const [entries, setEntries] = useState([])
  const [error, setError] = useState('')
  const [adding, setAdding] = useState(null)

  useLoad(() => user && getJson(`/api/users/${user.user_id}/library`), setEntries, [user, version])

  if (!user) {
    return (
      <Page title="Library">
        <EmptyState title="Choose who you are" description="Pick a user in the side bar to see their library." />
      </Page>
    )
  }

  // R11: entry holds the values this page loaded. The backend only saves if the row still has
  // them, and returns 409 if another device changed it since. onChanged() reloads either way.
  async function save(entry, change) {
    const next = { ...entry, ...change }
    setEntries(entries.map((e) => (e.game_id === entry.game_id ? next : e)))
    const err = await send('PUT', `/api/users/${user.user_id}/library/${entry.game_id}`, {
      status: next.status,
      hours_played: next.hours_played,
      expected_status: entry.status,
      expected_hours_played: entry.hours_played,
    })
    setError(err)
    onChanged()
  }

  const count = (s) => entries.filter((e) => e.status === s).length
  const shown = tab === 'all' ? entries : entries.filter((e) => e.status === tab)

  return (
    <Page title={`${user.username}'s library`} description="Changes save as you make them."
      actions={
        <Typeahead label="Add a game" isLabelHidden placeholder="Add a game…" startIcon="search"
          searchSource={gameSource} value={adding} width={300}
          onChange={(g) => { setAdding(null); if (g) onOpen(g.auxiliaryData) }} />
      }>
      <ErrorBanner error={error} />
      <TabList value={tab} onChange={setTab} hasDivider>
        <Tab value="all" label="All" endContent={<Badge label={String(entries.length)} />} />
        {STATUSES.map((s) => (
          <Tab key={s} value={s} label={capitalize(s)} endContent={<Badge label={String(count(s))} />} />
        ))}
      </TabList>
      <Table data={shown} idKey="game_id" hasHover
        emptyState={<EmptyState title="Nothing here yet" description="Add a game from Discover or the search box above." isCompact />}
        columns={[
          titleColumn(onOpen),
          {
            key: 'status', header: 'Status', width: 180,
            renderCell: (e) => <Selector label="Status" isLabelHidden size="sm" variant="ghost" options={STATUSES} value={e.status} onChange={(v) => save(e, { status: v })} />,
          },
          {
            key: 'hours', header: 'Hours', width: 140,
            renderCell: (e) => <NumberInput label="Hours played" isLabelHidden size="sm" min={0} step={0.1} value={Number(e.hours_played)} onChange={(v) => save(e, { hours_played: v })} />,
          },
          { key: 'added_at', header: 'Added', renderCell: (e) => <Text color="secondary" hasTabularNumbers>{e.added_at}</Text> },
        ]} />
    </Page>
  )
}

// Feature 4: the 10 highest-rated games in a genre, by average review score.
function TopRated({ genres, version, onOpen }) {
  const [genre, setGenre] = useState(null)
  const [games, setGames] = useState([])

  useLoad(() => genre && getJson(`/api/genre/${genre}/top`), setGames, [genre, version])

  return (
    <Page title="Top rated" description="The 10 highest-rated games in a genre, by average review score."
      actions={<Selector label="Genre" isLabelHidden placeholder="Choose a genre" hasClear hasSearch width={240}
        options={genres.map((g) => ({ value: String(g.genre_id), label: g.name }))}
        value={genre} onChange={(g) => { setGenre(g); setGames([]) }} />}>
      {genre
        ? (
          <Table data={games} idKey="game_id" hasHover
            emptyState={<EmptyState title="No rated games" description="No game in this genre has a score yet." isCompact />}
            columns={[
              { key: 'rank', header: '#', width: 48, renderCell: (g) => <Text color="secondary" hasTabularNumbers>{games.indexOf(g) + 1}</Text> },
              titleColumn(onOpen),
              { key: 'average_rating', header: 'Average rating', align: 'end', renderCell: (g) => <Text weight="semibold" hasTabularNumbers>{g.average_rating.toFixed(2)}</Text> },
              { key: 'rating_count', header: 'Ratings', align: 'end', renderCell: (g) => <Text color="secondary" hasTabularNumbers>{g.rating_count}</Text> },
            ]} />
        )
        : <EmptyState title="Choose a genre" description="Rankings appear once you pick a genre." />}
    </Page>
  )
}

// The chosen user's library entry for one game: add it, or update status and hours.
function LibraryEntryForm({ game, user, entry, onSaved }) {
  const [status, setStatus] = useState(entry?.status ?? 'backlog')
  const [hours, setHours] = useState(entry ? Number(entry.hours_played) : 0)
  const [error, setError] = useState('')

  async function save() {
    const err = entry
      ? await send('PUT', `/api/users/${user.user_id}/library/${game.game_id}`, {
        status,
        hours_played: hours ?? 0,
        expected_status: entry.status,
        expected_hours_played: entry.hours_played,
      })
      : await send('POST', `/api/users/${user.user_id}/library`, { game_id: game.game_id, status, hours_played: hours ?? 0 })
    setError(err)
    if (!err) onSaved()
  }

  return (
    <VStack gap={3}>
      <HStack justify="between" align="center">
        <Heading level={3}>{entry ? `In ${user.username}'s library` : `Add to ${user.username}'s library`}</Heading>
        {entry && <Badge label={entry.status} variant={STATUS_BADGE[entry.status]} />}
      </HStack>
      <HStack gap={3} align="end">
        <Selector label="Status" options={STATUSES} value={status} onChange={setStatus} width={140} />
        <NumberInput label="Hours played" min={0} step={0.1} value={hours} onChange={setHours} width={110} />
        <Button label={entry ? 'Update' : 'Add to library'} variant="primary" clickAction={save} />
      </HStack>
      <ErrorBanner error={error} />
    </VStack>
  )
}

// The chosen user's review of one game. It starts from their existing review, if any.
// An empty score box sends no score.
function ReviewForm({ game, user, review, onSaved }) {
  const [score, setScore] = useState(review?.score ?? null)
  const [body, setBody] = useState(review?.body ?? '')
  const [error, setError] = useState('')

  async function save() {
    const err = await send('PUT', `/api/users/${user.user_id}/reviews/${game.game_id}`, { score: score ?? null, body })
    setError(err)
    if (!err) onSaved()
  }

  return (
    <VStack gap={3}>
      <Heading level={3}>{review ? 'Your review' : 'Write a review'}</Heading>
      <NumberInput label="Score" description="1 to 10. Leave empty to post without a score." isOptional hasClear
        min={1} max={10} isIntegerOnly value={score} onChange={setScore} width={160} />
      <TextArea label="Review" isOptional maxLength={2000} rows={4} value={body} onChange={setBody} />
      <ErrorBanner error={error} />
      <HStack justify="end"><Button label={review ? 'Update review' : 'Post review'} variant="primary" clickAction={save} /></HStack>
    </VStack>
  )
}

// Game drawer: the chosen user's library entry and review, and every review (Feature 5).
function GameDrawer({ game, user, version, onChanged, onClose }) {
  const [reviews, setReviews] = useState([])
  const [library, setLibrary] = useState(null) // the user's library, null until loaded

  useLoad(() => game && getJson(`/api/games/${game.game_id}/reviews`), setReviews, [game, version])
  useLoad(() => game && user && getJson(`/api/users/${user.user_id}/library`), setLibrary, [game, user, version])

  const entry = library?.find((e) => e.game_id === game?.game_id)
  const own = user && reviews.find((r) => r.user_id === user.user_id)

  return (
    <Drawer isOpen={!!game} onOpenChange={(open) => { if (!open) onClose() }} label="Game details" width={480} padding={6}>
      {game && (
        <VStack gap={6}>
          <HStack justify="between" align="start" gap={3}>
            <VStack gap={1}>
              {game.year && <Text type="supporting" color="secondary">{game.year}</Text>}
              <Heading level={2}>{game.title}</Heading>
            </VStack>
            <Button label="Close" icon={<Icon icon="close" />} isIconOnly variant="ghost" onClick={onClose} />
          </HStack>

          <Section variant="muted" padding={4}>
            {!user
              ? <Text color="secondary">Pick a user in the side bar to add this game or review it.</Text>
              : library && (
                // The key resets the form to the saved entry after each save.
                <LibraryEntryForm key={`${entry?.status}|${entry?.hours_played}`} game={game} user={user} entry={entry} onSaved={onChanged} />
              )}
          </Section>

          {user && (
            <ReviewForm key={`${own?.created_at}|${own?.score}|${own?.body}`} game={game} user={user} review={own} onSaved={onChanged} />
          )}

          <Divider />

          <VStack gap={4}>
            <HStack justify="between" align="center">
              <Heading level={3}>Reviews</Heading>
              {reviews.length > 0 && <Text color="secondary">Newest first</Text>}
            </HStack>
            {reviews.length === 0
              ? <EmptyState title="No reviews yet" isCompact />
              : reviews.map((r) => (
                <HStack key={r.user_id} gap={3} align="start">
                  <Avatar name={r.username} size="sm" />
                  <VStack gap={1}>
                    <HStack gap={2} align="center" wrap="wrap">
                      <Text weight="semibold">{r.username}</Text>
                      {r.score != null && <Badge label={`${r.score}/10`} />}
                      <Text type="supporting" color="secondary">{r.created_at}</Text>
                    </HStack>
                    {r.body && <Text color="secondary">{r.body}</Text>}
                  </VStack>
                </HStack>
              ))}
          </VStack>
        </VStack>
      )}
    </Drawer>
  )
}

const PAGES = [
  { id: 'discover', label: 'Discover', icon: Compass, Component: Discover },
  { id: 'upcoming', label: 'Upcoming', icon: CalendarClock, Component: Upcoming },
  { id: 'top', label: 'Top rated', icon: Trophy, Component: TopRated },
  { id: 'library', label: 'Library', icon: Library, Component: MyLibrary },
]

export default function App() {
  const [platforms, setPlatforms] = useState([])
  const [genres, setGenres] = useState([])
  const [page, setPage] = useState('discover')
  const [userItem, setUserItem] = useState(null) // the "Viewing as" typeahead item
  const user = userItem?.auxiliaryData ?? null
  const [game, setGame] = useState(null) // the game open in the drawer
  // Bumped after every write, so pages and the drawer reload what they show.
  const [version, setVersion] = useState(0)
  const onChanged = () => setVersion((v) => v + 1)

  useEffect(() => {
    getJson('/api/platforms').then(setPlatforms)
    getJson('/api/genres').then(setGenres)
  }, [])

  const { Component } = PAGES.find((p) => p.id === page)
  const navItem = (p) => (
    <SideNavItem key={p.id} label={p.label} icon={p.icon} isSelected={page === p.id} onClick={() => setPage(p.id)} />
  )

  const sideNav = (
    <SideNav
      header={<SideNavHeading heading="Game Tracker" icon={<Icon icon={Gamepad2} />} />}
      footer={
        <VStack gap={2} padding={2}>
          <Typeahead label="Viewing as" placeholder="Search for a user" searchSource={userSource}
            value={userItem} onChange={setUserItem} />
          <Text type="supporting" color="secondary">Library, reviews and "For you" use this user.</Text>
        </VStack>
      }>
      <SideNavSection title="Browse">{PAGES.slice(0, 3).map(navItem)}</SideNavSection>
      <SideNavSection title="You">{navItem(PAGES[3])}</SideNavSection>
    </SideNav>
  )

  return (
    <AppShell sideNav={sideNav}>
      {/* The key resets page state when the user changes. */}
      <Component key={`${page}|${user?.user_id}`} user={user} platforms={platforms} genres={genres}
        version={version} onChanged={onChanged} onOpen={setGame} />
      <GameDrawer key={game?.game_id} game={game} user={user} version={version}
        onChanged={onChanged} onClose={() => setGame(null)} />
    </AppShell>
  )
}
