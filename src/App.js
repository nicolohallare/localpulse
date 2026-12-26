import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import './styles.css';
import { api, supabase, getLocation, distanceM, DEFAULT_LOCATION, findVideoUrl, setCountry, currentMichelin } from './lib';
import { Sheet, Spinner } from './ui';

import { Icon } from './ui';
import Discover from './screens/Discover';
import Place from './screens/Place';
import Deals from './screens/Deals';
import You from './screens/You';
import Creators from './screens/Creators';
import NearbyCheckIn from './screens/NearbyCheckIn';
import Ranks from './screens/Ranks';
import ShareVideo from './screens/ShareVideo';
import Feed from './screens/Feed';
import Profile from './screens/Profile';
import Admin from './screens/Admin';
import Mall, { MallList } from './screens/Mall';
import { PollNew, PollView } from './screens/Poll';
import { MyLists, ListView } from './screens/Lists';
import { pingOpen } from './numbers';
import GetAppBar from './getapp';
import { syncMyCards } from './promos';

// Shared from another app (TikTok → Share → Ube Banana): /?url=…&text=…
(function takeShare() {
  const q = new URLSearchParams(window.location.search);
  if (!q.has('url') && !q.has('text') && !q.has('title')) return;
  const link = findVideoUrl([q.get('url'), q.get('text'), q.get('title')].filter(Boolean).join(' '));
  window.history.replaceState(null, '', `/#/add${link ? `?u=${encodeURIComponent(link)}` : ''}`);
}());

function parseHash() {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [h, query] = raw.split('?');
  const [name, id] = h.split('/');
  const params = new URLSearchParams(query || '');
  if (name === 'add') return { name: 'add', url: params.get('u') || '' };
  if (name === 'poll' && id === 'new') return { name: 'pollnew', with: params.get('with') || '' };
  if (name === 'poll' && id) return { name: 'poll', id, fresh: params.get('new') === '1' };
  if (name === 'list' && id) return { name: 'list', id };
  if (name === 'u' && id) return { name: 'user', id };
  if (name === 'place' && id) return { name: 'place', id: decodeURIComponent(id) };
  if (name === 'mall' && id) return { name: 'mall', id: decodeURIComponent(id), demo: params.get('demo') === '1' };
  if (name === 'malls') return { name: 'malls' };
  if (name === 'ranks') return { name, id: ['creators', 'influencers'].includes(id) ? id : 'diners' };
  if (['deals', 'creators', 'you', 'checkin', 'feed', 'lists', 'admin'].includes(name)) return { name };
  if (name === 'michelin') return { name: 'discover', focus: params.get('new') === '1' ? 'michelin-new' : 'michelin' };
  return { name: 'discover' };
}

if (typeof window !== 'undefined' && 'scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';

const KEEP = new Set(['discover', 'feed', 'deals', 'you', 'user', 'poll', 'lists', 'list', 'creators', 'ranks', 'mall', 'malls']);
const routeKey = (r) => `${r.name}:${r.id || ''}`;

export default function App() {
  const [route, setRoute] = useState(parseHash);
  const [loc, setLoc] = useState({ ...DEFAULT_LOCATION, label: 'Finding you…' });
  const [locNote, setLocNote] = useState(null);
  const [michelin, setMichelin] = useState([]);
  const [focus, setFocus] = useState(null); // e.g. a shared link to the MICHELIN list
  const lastTab = useRef('discover');
  const navigatedInApp = useRef(false);

  // Screens you can go Back to stay open in the background, so Back returns to the same list,
  // filters and scroll position instead of reloading. Place pages aren't kept (their videos would keep playing).
  const scrollPos = useRef({});
  const forward = useRef(false);
  const [kept, setKept] = useState([]); // [{ key, route, n }], most recent first
  const keyRef = useRef('');

  useEffect(() => {
    const onHash = () => {
      scrollPos.current[keyRef.current] = window.scrollY;
      setRoute(parseHash());
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    if (route.name !== 'place' && route.name !== 'checkin') lastTab.current = route.name;
    if (route.focus) setFocus({ k: route.focus, n: Date.now() });
  }, [route]);

  const [picking, setPicking] = useState(false);

  // Use the phone's location. If it's blocked, use the area the person picked before,
  // or ask them where they are (instead of silently assuming one city).
  // `quiet` is for the automatic re-checks (app reopened, every few minutes): they never ask or show errors.
  const locRef = useRef(null);
  const lastLocate = useRef(0);
  const locate = useCallback(async ({ quiet = false } = {}) => {
    lastLocate.current = Date.now();
    const remembered = (key) => { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (x) { return null; } };
    const applyFix = (here) => {
      const cur = locRef.current;
      // Only move the list if you actually moved (about 150 m), so the screen doesn't reload for GPS jitter.
      if (cur && !cur.manual && !cur.isDefault && cur.lat != null && distanceM(cur, here) < 150) return;
      const fix = { lat: here.lat, lng: here.lng, label: 'Near you', isDefault: false };
      locRef.current = fix;
      setLoc(fix);
      setLocNote(null);
      try { localStorage.setItem('lp-last-fix', JSON.stringify({ ...fix, at: Date.now() })); } catch (x) { /* private mode */ }
    };
    const show = (l) => { locRef.current = l; setLoc(l); };
    if (quiet) {
      try { applyFix(await getLocation({ timeout: 15000, maxAge: 30000 })); } catch (e) { /* keep what we have */ }
      return;
    }
    // First answer fast (a reading from the last 2 minutes), then always get a fresh one in the background.
    let err;
    try {
      applyFix(await getLocation({ timeout: 8000, maxAge: 120000 }));
      getLocation({ timeout: 20000, maxAge: 0 }).then(applyFix).catch(() => {});
      return;
    } catch (e) { err = e; }
    // GPS was slow (indoors, at night). Show the last place we knew while we try again, instead of asking.
    const last = remembered('lp-last-fix');
    const saved = remembered('lp-area');
    if (!err.denied) {
      if (last && last.lat != null) show({ ...last, isDefault: false });
      else if (saved && saved.lat != null) show({ ...saved, isDefault: false, manual: true });
      try { return applyFix(await getLocation({ timeout: 25000, maxAge: 0 })); } catch (e) { err = e; }
    }
    if (last && last.lat != null && !err.denied) { show({ ...last, isDefault: false }); setLocNote(null); return; }
    if (saved && saved.lat != null) { show({ ...saved, isDefault: false, manual: true }); setLocNote(null); return; }
    if (last && last.lat != null) { show({ ...last, isDefault: false }); setLocNote(null); return; }
    // We've never known where they are: only now ask.
    show({ ...DEFAULT_LOCATION, label: 'Set your area' });
    setLocNote(`${err.message} Tap “Set your area” to see places near you.`);
    setPicking(true);
  }, []);

  // Re-check by itself: when the app comes back to the screen (after 30 s away) and every 3 minutes while open.
  useEffect(() => {
    const again = () => {
      if (document.visibilityState !== 'visible') return;
      if (locRef.current && locRef.current.manual) return; // they picked an area by hand; leave it
      if (Date.now() - lastLocate.current > 30000) locate({ quiet: true });
    };
    document.addEventListener('visibilitychange', again);
    window.addEventListener('focus', again);
    const t = setInterval(() => { if (Date.now() - lastLocate.current > 170000) again(); }, 60000);
    return () => { document.removeEventListener('visibilitychange', again); window.removeEventListener('focus', again); clearInterval(t); };
  }, [locate]);

  const pickArea = useCallback((p) => {
    const area = { lat: p.lat, lng: p.lng, label: p.name };
    try { localStorage.setItem('lp-area', JSON.stringify(area)); } catch (x) { /* private mode */ }
    locRef.current = { ...area, isDefault: false, manual: true };
    setLoc(locRef.current);
    setLocNote(null);
    setPicking(false);
  }, []);

  useEffect(() => { locate(); }, [locate]);
  useEffect(() => { syncMyCards(); pingOpen(); }, []);

  // Back from the admin sign-in email: /?admin=1#access_token=… → wait for the session, then open admin.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('admin') !== '1') return;
    supabase.auth.getSession().then(() => {
      window.history.replaceState(null, '', '/#/admin');
      setRoute(parseHash());
    });
  }, []);

  const [, setCc] = useState('PH');
  useEffect(() => { api.config().then((c) => { setCountry(c.country); setCc(c.country); }).catch(() => {}); }, []);

  useEffect(() => {
    api.michelin().then((rows) => { if (rows.length) setMichelin(currentMichelin(rows)); else throw new Error('empty'); })
      .catch(() => supabase.from('michelin_listings').select('*').then(({ data }) => setMichelin(currentMichelin(data || []))));
  }, []);

  const go = useCallback((path) => {
    navigatedInApp.current = true;
    forward.current = true;
    window.location.hash = path;
  }, []);
  const openPlace = useCallback((id) => go(`/place/${encodeURIComponent(id)}`), [go]);
  const back = useCallback(() => {
    if (navigatedInApp.current && window.history.length > 1) window.history.back();
    else go(lastTab.current === 'discover' ? '/' : `/${lastTab.current}`);
  }, [go]);

  const tab = route.name === 'checkin' ? lastTab.current : route.name;
  const keepable = KEEP.has(route.name);
  const curKey = route.name === 'checkin' ? keyRef.current : routeKey(route);

  useLayoutEffect(() => {
    if (route.name === 'checkin') return; // the check-in sheet opens over the current screen
    const key = routeKey(route);
    const wasForward = forward.current;
    forward.current = false;
    keyRef.current = key;
    if (keepable) {
      setKept((list) => {
        const old = list.find((k) => k.key === key);
        // Going forward to a screen (except Discover) shows it fresh; Back shows it as you left it.
        const fresh = !old || (wasForward && route.name !== 'discover');
        const entry = fresh ? { key, route, n: (old ? old.n + 1 : 0) } : old;
        return [entry, ...list.filter((k) => k.key !== key)].slice(0, 6);
      });
    }
    const y = !wasForward ? scrollPos.current[key] : 0;
    window.scrollTo(0, y || 0);
    requestAnimationFrame(() => window.scrollTo(0, y || 0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route]);
  const openUser = (uid) => go(`/u/${uid}`);
  const openList = (lid) => go(`/list/${lid}`);
  const TABS = ['discover', 'feed', 'deals', 'you'];
  const showTabs = TABS.includes(tab) || tab === 'creators' || tab === 'ranks' || tab === 'mall' || tab === 'malls';

  function keptScreen(r, active) {
    switch (r.name) {
      case 'discover': return <Discover loc={loc} locNote={locNote} onRetryLocation={() => setPicking(true)} michelin={michelin}
        onOpen={openPlace} onOpenProfile={() => go('/you')} onAddVideo={() => go('/add')} active={active} focus={focus} />;
      case 'deals': return <Deals onOpen={openPlace} loc={loc} />;
      case 'you': return <You onOpen={openPlace} onOpenCreators={() => go('/creators')} onOpenRanks={() => go('/ranks')}
        onOpenUser={openUser} onOpenLists={() => go('/lists')} onOpenAdmin={() => go('/admin')} />;
      case 'feed': return <Feed onOpenPlace={openPlace} onOpenUser={openUser} onOpenCreators={() => go('/creators')} onOpenRanks={() => go('/ranks/influencers')} />;
      case 'user': return <Profile id={r.id} onBack={back} onOpenPlace={openPlace} onOpenUser={openUser} onOpenList={openList} />;
      case 'poll': return <PollView id={r.id} fresh={r.fresh} onBack={back} onOpenPlace={openPlace} />;
      case 'lists': return <MyLists onBack={back} onOpenList={openList} />;
      case 'list': return <ListView id={r.id} loc={loc} onBack={back} onOpenPlace={openPlace} onOpenUser={openUser} />;
      case 'creators': return <Creators onBack={back} onOpenRanks={() => go('/ranks/creators')} onAddVideo={() => go('/add')} />;
      case 'ranks': return <Ranks initial={r.id} onBack={back} onOpenUser={openUser} />;
      case 'mall': return <Mall id={r.id} demo={r.demo} loc={loc} onBack={back} onOpen={openPlace} />;
      case 'malls': return <MallList onBack={back} onOpenMall={(m) => go(`/mall/${m}`)} />;
      default: return null;
    }
  }

  return (
    <div className="app">
      <main className="app-main">
        {kept.map((k) => (
          <div key={`${k.key}#${k.n}`} hidden={k.key !== curKey}>{keptScreen(k.route, k.key === curKey)}</div>
        ))}
        {tab === 'pollnew' && <PollNew key={route.with} loc={loc} withPlace={route.with} onBack={back} onCreated={(pid) => window.location.replace(`#/poll/${pid}?new=1`)} />}
        {tab === 'admin' && <Admin loc={loc} onBack={back} onOpenPlace={openPlace} />}
        {tab === 'add' && <ShareVideo key={route.url} initialUrl={route.url} loc={loc} onBack={back} onOpen={openPlace} />}
        {route.name === 'place' && (
          <Place key={route.id} id={route.id} loc={loc} michelin={michelin} onBack={back} onOpenCreators={() => go('/creators')}
            onOpenUser={openUser} onNewPoll={(pid) => go(`/poll/new?with=${encodeURIComponent(pid)}`)} />
        )}
      </main>

      {picking && <AreaPicker onPick={pickArea} onUseGps={() => { setPicking(false); locRef.current = null; locate(); }} onClose={() => setPicking(false)} />}

      {route.name === 'checkin' && (
        <NearbyCheckIn onClose={back} onPick={(id) => { window.location.replace(`#/place/${encodeURIComponent(id)}`); }} />
      )}

      <GetAppBar route={route.name} visible={route.name !== 'place' && showTabs} />
      {route.name !== 'place' && showTabs && (
        <nav className="tabbar" aria-label="Main">
          <TabLink icon="compass" label="Discover" active={tab === 'discover'} onClick={() => go('/')} />
          <TabLink icon="feed" label="Feed" active={tab === 'feed'} onClick={() => go('/feed')} />
          <button className="tab tab-center" onClick={() => go('/checkin')}>
            <span className="tab-fab"><Icon name="check" size={24} stroke={2.6} /></span>
            <span>Check in</span>
          </button>
          <TabLink icon="tag" label="Deals" active={tab === 'deals'} onClick={() => go('/deals')} />
          <TabLink icon="user" label="You" active={tab === 'you'} onClick={() => go('/you')} />
        </nav>
      )}
    </div>
  );
}

function TabLink({ icon, label, active, onClick }) {
  return (
    <button className={`tab ${active ? 'tab-on' : ''}`} aria-current={active ? 'page' : undefined} onClick={onClick}>
      <Icon name={icon} size={23} />
      <span>{label}</span>
    </button>
  );
}

function AreaPicker({ onPick, onUseGps, onClose }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState(null);
  const [busy, setBusy] = useState(false);
  async function search(e) {
    e.preventDefault();
    if (!q.trim()) return;
    setBusy(true);
    const r = await api.search(`${q.trim()} Philippines`).catch(() => []);
    setResults(r);
    setBusy(false);
  }
  return (
    <Sheet title="Where are you?" onClose={onClose}>
      <div className="stack-12">
        <button className="btn btn-primary" onClick={onUseGps}>Use my current location</button>
        <p className="small muted center">or type your city, town or area</p>
        <form className="dish-add" onSubmit={search}>
          <label className="sr-only" htmlFor="area-q">City or area</label>
          <input id="area-q" placeholder="e.g. Antipolo, Cebu City, Kapitolyo" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
          <button className="soft-btn" disabled={!q.trim() || busy}>Search</button>
        </form>
        {busy && <Spinner />}
        {results && results.length === 0 && <p className="small muted">No matches. Try a bigger area, like the city name.</p>}
        {(results || []).slice(0, 6).map((p) => (
          <button key={p.id} className="pick-row" onClick={() => onPick({ ...p, name: q.trim().replace(/^./, (c) => c.toUpperCase()) })}>
            <span className="grow"><span className="row-title-sm block">{p.name}</span>{p.address && <span className="tiny muted">{p.address}</span>}</span>
          </button>
        ))}
      </div>
    </Sheet>
  );
}
