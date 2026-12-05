import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import campusPhoto from '../christ.jpg';
import universityLogo from '../logo.png';
import './App.css';
import './landing.css';

const categories = [
  ['electronics', 'Electronics'],
  ['documents', 'IDs & Documents'],
  ['accessories', 'Personal Accessories'],
  ['keys', 'Keys & Access'],
  ['academic', 'Books & Calculators'],
  ['bags', 'Bags & Pouches'],
];

const categoryIcons = {
  electronics: <><path d="M4 15v-3a8 8 0 0 1 16 0v3" /><rect x="3" y="14" width="4.5" height="7" rx="2" /><rect x="16.5" y="14" width="4.5" height="7" rx="2" /></>,
  documents: <><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 8h8M8 12h8M8 16h5" /></>,
  accessories: <><path d="M9 6V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V6" /><path d="M5 8h14l1 12H4L5 8Z" /><path d="M9 11v2m6-2v2" /></>,
  keys: <><circle cx="8" cy="15" r="5" /><path d="m11.5 11.5 8.5-8.5M16 7l3 3M18 5l2 2" /></>,
  academic: <><rect x="5" y="2.5" width="14" height="19" rx="2" /><path d="M8 6h8v3H8zM8.5 13h.01M12 13h.01M15.5 13h.01M8.5 17h.01M12 17h.01M15.5 17h.01" /></>,
  bags: <><path d="M9 6V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V6" /><rect x="4" y="6" width="16" height="15" rx="2" /><path d="M4 12h16M10 12v2h4v-2" /></>,
};

function CategoryIcon({ category }) {
  return <svg className="item-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{categoryIcons[category] || categoryIcons.accessories}</svg>;
}

function readCsrfCookie() {
  const cookie = document.cookie.split(';').map(part => part.trim())
    .find(part => part.startsWith('lc_csrf='));
  return cookie ? decodeURIComponent(cookie.slice('lc_csrf='.length)) : '';
}

async function request(path, options = {}, canRefresh = true) {
  const response = await fetch(path, { credentials: 'same-origin', ...options });
  if (response.status === 401 && canRefresh && !path.startsWith('/api/auth/')) {
    const csrfToken = readCsrfCookie();
    if (csrfToken) {
      const refresh = await fetch('/api/auth/refresh', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'x-csrf-token': csrfToken },
      });
      if (refresh.ok) return request(path, options, false);
    }
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || data.message || 'The request could not be completed.');
  return data;
}

async function uploadPhoto(file) {
  if (!file || !file.name) return '';
  const body = new FormData();
  body.append('photo', file);
  const result = await request('/api/upload', { method: 'POST', body });
  return result.fileUrl;
}

function categoryName(value) {
  return categories.find(([key]) => key === value)?.[1] || value || 'Belonging';
}

function dateLabel(value) {
  if (!value) return 'Recently';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleDateString('en-GB');
}

function parseLostDateTime(dateText, timeText) {
  const date = dateText.trim();
  const time = timeText.trim();
  if (!date && !time) return { value: '' };
  if (!date || !time) {
    return { error: 'Enter both the date and time, or leave both blank.' };
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return { error: 'Choose a valid date from the calendar.' };
  const [, yearText, monthText, dayText] = match;
  const day = Number(dayText);
  const month = Number(monthText);
  const year = Number(yearText);
  const [hours, minutes] = time.split(':').map(Number);
  const calendarDate = new Date(Date.UTC(year, month - 1, day));
  if (year < 1000 || calendarDate.getUTCFullYear() !== year ||
      calendarDate.getUTCMonth() !== month - 1 || calendarDate.getUTCDate() !== day ||
      !Number.isInteger(hours) || hours < 0 || hours > 23 ||
      !Number.isInteger(minutes) || minutes < 0 || minutes > 59) {
    return { error: 'Choose a valid date and enter a valid time.' };
  }
  const localDate = new Date(`${yearText}-${monthText}-${dayText}T${time}`);
  if (Number.isNaN(localDate.getTime()) || localDate.getFullYear() !== year ||
      localDate.getMonth() !== month - 1 || localDate.getDate() !== day ||
      localDate.getHours() !== hours || localDate.getMinutes() !== minutes) {
    return { error: 'That date and time is not valid in your local time zone.' };
  }
  return { value: localDate.toISOString() };
}

function Field({ label, children }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}

function App() {
  const [items, setItems] = useState([]);
  const [locations, setLocations] = useState([]);
  const [reports, setReports] = useState([]);
  const [foundReports, setFoundReports] = useState([]);
  const [claims, setClaims] = useState([]);
  const searchInput = useRef(null);
  const [user, setUser] = useState(null);
  const [modal, setModal] = useState('');
  const [selectedItem, setSelectedItem] = useState(null);
  const [challengeQuestions, setChallengeQuestions] = useState([]);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [location, setLocation] = useState('all');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState(null);
  const [claimPass, setClaimPass] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState('');
  const [passwordResetToken, setPasswordResetToken] = useState('');
  const [staffInviteMessage, setStaffInviteMessage] = useState('');
  const [staffInviteRole, setStaffInviteRole] = useState('security');

  const itemQuery = useCallback(() => {
    const params = new URLSearchParams();
    if (query.trim()) params.set('search', query.trim());
    if (category !== 'all') params.set('category', category);
    if (location !== 'all') params.set('location', location);
    const suffix = params.toString();
    return `/api/found-items${suffix ? `?${suffix}` : ''}`;
  }, [query, category, location]);

  const notify = useCallback((message, tone = 'success') => {
    setToast({ message, tone });
    window.setTimeout(() => setToast(null), 4200);
  }, []);

  const refreshItems = useCallback(async () => {
    const data = await request(itemQuery());
    setItems(data.items);
    setLocations(data.locations || []);
  }, [itemQuery]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    request(itemQuery())
      .then(data => {
        if (active) {
          setItems(data.items);
          setLocations(data.locations || []);
        }
      })
      .catch(error => { if (active) notify(error.message, 'error'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [itemQuery, notify]);

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams(window.location.search);
    const verificationToken = params.get('verify-email');
    const resetToken = params.get('reset-password');
    if (resetToken) {
      setPasswordResetToken(resetToken);
      setModal('reset-password');
    }
    if (verificationToken || resetToken) {
      window.history.replaceState({}, '', window.location.pathname);
    }
    request('/api/auth/csrf')
      .then(() => {
        if (!verificationToken) return null;
        return request('/api/auth/verify-email', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: verificationToken }),
        });
      })
      .then(data => {
        if (data && active) {
          notify(data.message);
        }
        return request('/api/auth/me');
      })
      .then(data => { if (active && data?.authenticated) setUser(data.user); })
      .catch(error => { if (active) notify(error.message, 'error'); });
    return () => { active = false; };
  }, [notify]);

  useEffect(() => {
    if (!user) {
      setReports([]);
      setFoundReports([]);
      setClaims([]);
      return;
    }
    let active = true;
    const studentId = encodeURIComponent(user.studentId || '');
    Promise.all([
      request(`/api/lost-items/my-reports?studentId=${studentId}`),
      request('/api/found-items/my-reports'),
      request(`/api/claims/my-claims?studentId=${studentId}`),
    ])
      .then(([reportData, foundReportData, claimData]) => {
        if (active) {
          setReports(reportData.reports);
          setFoundReports(foundReportData.reports);
          setClaims(claimData.claims);
        }
      })
      .catch(error => { if (active) notify(error.message, 'error'); });
    return () => { active = false; };
  }, [user, notify]);

  useEffect(() => {
    if (!modal) return undefined;
    const onKeyDown = event => {
      if (event.key === 'Escape') setModal('');
    };
    document.addEventListener('keydown', onKeyDown);
    document.body.classList.add('modal-open');
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.classList.remove('modal-open');
    };
  }, [modal]);

  useEffect(() => {
    const onKeyDown = event => {
      const activeTag = document.activeElement?.tagName;
      if (event.key === '/' && activeTag !== 'INPUT' && activeTag !== 'TEXTAREA') {
        event.preventDefault();
        searchInput.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const visibleItems = useMemo(() => items.filter(item => item.status !== 'returned'), [items]);

  useEffect(() => {
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion || !('IntersectionObserver' in window)) return undefined;
    const observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -32px 0px' });
    document.documentElement.classList.add('motion-ready');
    document.querySelectorAll('.reveal:not(.is-visible)').forEach(element => observer.observe(element));
    return () => {
      observer.disconnect();
      document.documentElement.classList.remove('motion-ready');
    };
  }, [visibleItems, reports, claims, user, loading]);

  function showModal(name) {
    setModal(name);
    setMenuOpen(false);
  }

  function requireSignIn(action) {
    if (user) {
      if (action === 'lost' || action === 'found') showModal(`report-${action}`);
      if (action === 'claim' && selectedItem) showModal('claim');
      return;
    }
    setPendingAction(action);
    showModal('login');
    notify('Sign in with your campus email to continue.', 'info');
  }

  async function handleLogin(event) {
    event.preventDefault();
    setBusy(true);
    try {
      const data = await request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.fromEntries(new FormData(event.currentTarget).entries())),
      });
      setUser(data.user);
      setModal('');
      notify(`Welcome, ${data.user.name}.`);
      const action = pendingAction;
      setPendingAction('');
      if (action === 'lost' || action === 'found') showModal(`report-${action}`);
      if (action === 'claim' && selectedItem) showModal('claim');
    } catch (error) {
      notify(error.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleRegister(event) {
    event.preventDefault();
    setBusy(true);
    try {
      const formData = new FormData(event.currentTarget);
      const data = await request('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.fromEntries(formData.entries())),
      });
      setModal('login');
      notify(data.message, 'info');
    } catch (error) {
      notify(error.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleForgotPassword(event) {
    event.preventDefault();
    setBusy(true);
    try {
      const email = new FormData(event.currentTarget).get('email');
      const data = await request('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      setModal('login');
      notify(data.message, 'info');
    } catch (error) {
      notify(error.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleResendVerification(event) {
    event.preventDefault();
    setBusy(true);
    try {
      const email = new FormData(event.currentTarget).get('email');
      const data = await request('/api/auth/verify-email/resend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      setModal('login');
      notify(data.message, 'info');
    } catch (error) {
      notify(error.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleResetPassword(event) {
    event.preventDefault();
    setBusy(true);
    try {
      const params = new URLSearchParams(window.location.search);
      const formData = new FormData(event.currentTarget);
      const data = await request('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: passwordResetToken,
          password: formData.get('password'),
        }),
      });
      setModal('login');
      setPasswordResetToken('');
      notify(data.message, 'info');
    } catch (error) {
      notify(error.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleStaffInvite(event) {
    event.preventDefault();
    const inviteForm = event.currentTarget;
    setBusy(true);
    setStaffInviteMessage('');
    try {
      const form = Object.fromEntries(new FormData(inviteForm).entries());
      const body = {
        name: form.name,
        email: form.email,
        role: form.role,
        ...(form.role === 'security' ? { badgeId: form.badgeId } : {}),
      };
      const data = await request('/api/admin/users', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-csrf-token': readCsrfCookie(),
        },
        body: JSON.stringify(body),
      });
      setStaffInviteMessage(data.message || 'Invitation sent.');
      inviteForm.reset();
      setStaffInviteRole('security');
      notify(`Invitation sent to ${data.user.email}.`);
    } catch (error) {
      notify(error.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    try {
      await request('/api/auth/logout', {
        method: 'POST',
        headers: { 'x-csrf-token': readCsrfCookie() },
      });
      setUser(null);
      notify('You have signed out.', 'info');
    } catch (error) {
      notify(error.message, 'error');
    }
  }

  async function openItem(item) {
    setSelectedItem(item);
    setChallengeQuestions([]);
    showModal('details');
    try {
      const data = await request(`/api/found-items/${encodeURIComponent(item.id)}`);
      setSelectedItem(data.item);
      setChallengeQuestions(data.item.challengeQuestions || []);
    } catch (error) {
      notify(error.message, 'error');
    }
  }

  async function updateFoundItem(event) {
    event.preventDefault();
    if (!selectedItem) return;
    setBusy(true);
    const form = event.currentTarget;
    const values = new FormData(form);
    try {
      const photo = values.get('photo');
      const payload = Object.fromEntries(values.entries());
      delete payload.photo;
      payload.photoUrl = photo?.name ? await uploadPhoto(photo) : selectedItem.photoUrl || '';
      const data = await request(`/api/found-items/${encodeURIComponent(selectedItem.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      setSelectedItem(data.item);
      setModal('details');
      await refreshItems();
      notify('Found item updated.');
    } catch (error) {
      notify(error.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function deleteFoundItem() {
    if (!selectedItem || !window.confirm(`Delete "${selectedItem.title}" from the catalog?`)) return;
    setBusy(true);
    try {
      await request(`/api/found-items/${encodeURIComponent(selectedItem.id)}`, { method: 'DELETE' });
      setSelectedItem(null);
      setModal('');
      await refreshItems();
      notify('Found item deleted.');
    } catch (error) {
      notify(error.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function markItemReturned() {
    if (!selectedItem) return;
    setBusy(true);
    try {
      const data = await request(`/api/found-items/${encodeURIComponent(selectedItem.id)}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'returned' }),
      });
      setSelectedItem(data.item);
      await refreshItems();
      notify('Item marked as returned.');
    } catch (error) {
      notify(error.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function submitReport(event, type) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    if (type === 'lost') {
      const parsedDateTime = parseLostDateTime(
        String(values.get('lostDate') || ''),
        String(values.get('lostTime') || '')
      );
      if (parsedDateTime.error) {
        notify(parsedDateTime.error, 'error');
        return;
      }
      values.delete('lostDate');
      values.delete('lostTime');
      if (parsedDateTime.value) values.set('lostDateTime', parsedDateTime.value);
    }
    setBusy(true);
    try {
      const photoUrl = await uploadPhoto(values.get('photo'));
      const payload = Object.fromEntries(values.entries());
      delete payload.photo;
      if (type === 'lost') {
        payload.approxLocation = payload.location;
        delete payload.location;
        payload.studentId = user.studentId || '';
        payload.contactEmail = payload.contactEmail || user.email;
      } else {
        payload.custodyLocation = {
          security: 'Central Security Desk (Room 104)',
          reception: 'Department Reception Desk',
          finder: 'With Campus Finder',
        }[payload.custodyLocation] || 'Central Security Desk (Room 104)';
        payload.challengeQuestions = [0, 1, 2].map(index => ({
          prompt: payload[`challengeQuestion${index}`],
          answer: payload[`challengeAnswer${index}`],
        }));
        [0, 1, 2].forEach(index => {
          delete payload[`challengeQuestion${index}`];
          delete payload[`challengeAnswer${index}`];
        });
      }
      const data = await request(`/api/${type}-items`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-csrf-token': readCsrfCookie(),
        },
        body: JSON.stringify({ ...payload, photoUrl }),
      });
      form.reset();
      setModal('');
      if (type === 'lost') {
        const match = data.matches?.[0];
        notify(match
          ? `Report posted. A possible match was found: ${match.foundItemTitle} (${match.matchPercentage}).`
          : 'Lost-item report submitted. We will scan for matches.');
      } else {
        notify(data.item.status === 'pending_review'
          ? 'Found item reported and awaiting staff review. Track it under My reports.'
          : data.piiSanitized
            ? 'Found item reported. Personal details were masked before saving.'
            : 'Thank you. The found item has been added to the campus catalog.');
      }
      await refreshItems();
      if (user) {
        if (type === 'found') {
          const result = await request('/api/found-items/my-reports');
          setFoundReports(result.reports);
        } else {
          const result = await request(`/api/lost-items/my-reports?studentId=${encodeURIComponent(user.studentId || '')}`);
          setReports(result.reports);
        }
      }
    } catch (error) {
      notify(error.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function submitClaim(event) {
    event.preventDefault();
    if (!selectedItem) return;
    setBusy(true);
    const values = new FormData(event.currentTarget);
    try {
      const data = await request('/api/claims', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          foundItemId: selectedItem.id,
          answers: [0, 1, 2].map(index => values.get(`challengeAnswer${index}`)),
          proofDetails: values.get('proofDetails'),
        }),
      });
      setClaimPass(data.offlinePass);
      setModal('pass');
      notify('Your claim pass is ready. Save the code for pickup.');
      const result = await request(`/api/claims/my-claims?studentId=${encodeURIComponent(user.studentId || '')}`);
      setClaims(result.claims);
    } catch (error) {
      notify(error.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function rescanMatches() {
    setBusy(true);
    try {
      const result = await request('/api/matches/re-scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      notify(`Match scan complete: ${result.totalActiveReportsScanned} active report(s) checked.`);
    } catch (error) {
      notify(error.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="site-shell">
      <header className="topbar">
        <a className="brand" href="#home" aria-label="LostConnect home">
          <img className="brand-logo" src={universityLogo} alt="Christ University" />
          <span className="brand-copy"><strong>LostConnect</strong><small>CHRIST UNIVERSITY</small></span>
        </a>
        <button className="menu-toggle" onClick={() => setMenuOpen(!menuOpen)} aria-label="Toggle navigation" aria-expanded={menuOpen}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg></button>
        <nav className={menuOpen ? 'nav-links nav-open' : 'nav-links'}>
          <a href="#browse" onClick={() => setMenuOpen(false)}>Browse</a>
          <a href="#how-it-works" onClick={() => setMenuOpen(false)}>How it works</a>
          <a href="#my-reports" onClick={() => setMenuOpen(false)}>My reports</a>
          <a href="#contact" onClick={() => setMenuOpen(false)}>Security desk</a>
        </nav>
        <div className="account-actions">
          {user ? (
            <>
              <span className="user-chip">{user.name}</span>
              {user.role === 'admin' && <button className="button button-outline button-small" onClick={() => { setStaffInviteMessage(''); setStaffInviteRole('security'); showModal('staff-invite'); }}>Invite personnel</button>}
              <button className="button button-outline button-small" onClick={handleLogout}>Sign out</button>
            </>
          ) : (
            <button className="button button-outline button-small" onClick={() => showModal('login')}>Sign in</button>
          )}
          <button className="button button-primary button-small" onClick={() => requireSignIn('lost')}>＋ Report item</button>
        </div>
      </header>

      <main>
        <section className="hero" id="home" style={{ '--hero-image': `url("${campusPhoto}")` }}>
          <div className="hero-copy reveal">
            <p className="eyebrow"><span className="live-dot" /> CAMPUS LOST & FOUND</p>
            <h1>Lost something?<br /><em>Let’s bring it home.</em></h1>
            <p className="hero-description">A thoughtful, trusted way to reconnect Christ University students with the things that matter.</p>
            <div className="hero-actions">
              <a className="button button-gold" href="#browse">Browse found items <span>→</span></a>
              <button className="button button-glass" onClick={() => requireSignIn('lost')}>Report a lost item</button>
            </div>
            <div className="hero-stats" aria-label="Campus service highlights">
              <div><strong>{items.length}</strong><span>items waiting</span></div>
              <div><strong>3</strong><span>steps to reunite</span></div>
              <div><strong>24/7</strong><span>online catalog</span></div>
            </div>
          </div>
        </section>

        <section className="search-panel reveal" aria-label="Search found items">
          <div className="search-input-wrap"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 4.5 4.5" /></svg><input ref={searchInput} aria-label="Search items" placeholder="Item, place, or details…" value={query} onChange={event => setQuery(event.target.value)} /><kbd>/</kbd></div>
          <span className="search-divider" />
          <label className="select-wrap"><span>Category</span><select value={category} onChange={event => setCategory(event.target.value)}><option value="all">All categories</option>{categories.map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>
          <label className="select-wrap"><span>Location</span><select value={location} onChange={event => setLocation(event.target.value)}><option value="all">All locations</option>{locations.map(place => <option key={place} value={place}>{place}</option>)}</select></label>
        </section>

        <section className="section catalog-section" id="browse">
          <div className="section-heading">
            <div><p className="eyebrow">THE CAMPUS CATALOG</p><h2>Recently found</h2><p className="section-description">Every item is safely held by a campus desk or finder.</p></div>
            <span className="count-pill">{visibleItems.length} {visibleItems.length === 1 ? 'item' : 'items'}</span>
          </div>
          {loading ? <div className="empty-state">Loading the campus catalog…</div> : visibleItems.length === 0 ? (
            <div className="empty-state"><span>⌕</span><h3>No items found</h3><p>Try another search or clear your filters.</p><button className="text-button" onClick={() => { setQuery(''); setCategory('all'); setLocation('all'); }}>Clear filters</button></div>
          ) : (
            <div className="item-grid">
              {visibleItems.map((item, index) => (
                <article className="item-card reveal" key={item.id} style={{ '--reveal-index': index % 6 }}>
                  <div className={`item-visual visual-${index % 4}`}>
                    {item.photoUrl ? <img src={item.photoUrl} alt="" /> : <CategoryIcon category={item.category} />}
                    <span className="status-pill">{item.status === 'at_reception' ? 'At reception' : 'In custody'}</span>
                  </div>
                  <div className="item-body">
                    <div className="item-meta"><span>{categoryName(item.category)}</span><time>{dateLabel(item.date || item.createdAt)}</time></div>
                    <h3>{item.title}</h3>
                    <p className="item-description">{item.description}</p>
                    <div className="item-location"><span>⌖</span><span>{item.location}</span></div>
                    <div className="item-footer"><span className="item-code">#{item.itemCode || `LC-${item.id}`}</span><button onClick={() => openItem(item)}>View details <span>→</span></button></div>
                  </div>
                </article>
              ))}
            </div>
          )}
          <div className="catalog-footer"><button className="button button-outline" onClick={() => requireSignIn('found')}>＋ Report a found item</button><button className="text-button" onClick={refreshItems}>Refresh catalog ↻</button></div>
        </section>

        <section className="steps-section" id="how-it-works">
          <div className="section-heading centered"><div><p className="eyebrow">SIMPLE, SAFE, CAMPUS-READY</p><h2>From lost to found</h2><p className="section-description">A few careful steps are all it takes to bring a belonging home.</p></div></div>
          <div className="steps-grid">
            <article className="reveal" style={{ '--reveal-index': 0 }}><span className="step-number">01</span><span className="step-icon">↗</span><h3>Share the details</h3><p>Post a lost report with the item’s details and where you last remember seeing it.</p></article>
            <article className="reveal" style={{ '--reveal-index': 1 }}><span className="step-number">02</span><span className="step-icon">⌕</span><h3>Find a possible match</h3><p>Our campus catalog and similarity matching help surface likely belongings.</p></article>
            <article className="reveal" style={{ '--reveal-index': 2 }}><span className="step-number">03</span><span className="step-icon">♡</span><h3>Verify and reunite</h3><p>Prove ownership and collect safely from the listed campus security desk.</p></article>
          </div>
        </section>

        <section className="section reports-section" id="my-reports">
          <div className="reports-card reveal">
            <div className="reports-intro"><p className="eyebrow">YOUR CAMPUS ACTIVITY</p><h2>My reports & claims</h2><p>Keep track of your found and lost reports, likely matches, and claim passes in one place.</p>{user && <button className="button button-light" onClick={rescanMatches} disabled={busy}>↻ Re-scan for matches</button>}</div>
            {user ? (
              <div className="activity-list">
                <h3>Found-item reports <span>{foundReports.length}</span></h3>
                {foundReports.length === 0 && <p className="activity-empty">You haven't submitted a found-item report yet.</p>}
                {foundReports.map(report => <div className="activity-row" key={report.id}><span className="activity-icon">✓</span><div><strong>{report.title}</strong><small>{report.itemCode} · {report.location}</small></div><span className="activity-status">{report.status.replaceAll('_', ' ')}</span></div>)}
                <h3>Lost-item reports <span>{reports.length}</span></h3>
                {reports.length === 0 && <p className="activity-empty">You haven't submitted a lost-item report yet.</p>}
                {reports.map(report => <div className="activity-row" key={report.id}><span className="activity-icon">⌕</span><div><strong>{report.title}</strong><small>{report.matchCount ? `${report.matchCount} possible match${report.matchCount === 1 ? '' : 'es'} · Best: ${report.topMatch?.foundItemTitle}` : 'Scanning the campus catalog'}</small></div><span className="activity-status">{report.status}</span></div>)}
                <h3 className="claims-heading">Claim passes <span>{claims.length}</span></h3>
                {claims.length === 0 && <p className="activity-empty">Claimed items and pickup codes will appear here.</p>}
                {claims.map(claim => <div className="activity-row" key={claim.id}><span className="activity-icon">✓</span><div><strong>{claim.foundItemTitle}</strong><small>{claim.claimCode} · {claim.status.replaceAll('_', ' ')}</small></div><span className="activity-status">{dateLabel(claim.createdAt)}</span></div>)}
              </div>
            ) : <div className="reports-guest"><span className="guest-icon">⌑</span><h3>Your reports, all together</h3><p>Sign in with your campus email to submit a report and keep track of your claims.</p><button className="button button-primary" onClick={() => showModal('login')}>Sign in to view reports</button></div>}
          </div>
        </section>

        <section className="contact-banner reveal" id="contact"><div><p className="eyebrow">NEED A HAND?</p><h2>We’re here to help you reunite.</h2><p>For in-person pickup and verification, visit the Central Security Desk.</p></div><div className="desk-card"><span className="desk-icon">⌖</span><div><strong>Central Security Desk</strong><span>Central Block · Room 104</span><span>Bring your campus ID for pickup</span></div><a href="mailto:security.desk@christuniversity.in">Contact →</a></div></section>
      </main>

      <footer className="site-footer"><a className="brand footer-brand" href="#home"><img className="brand-logo" src={universityLogo} alt="" /><span className="brand-copy"><strong>LostConnect</strong><small>CHRIST UNIVERSITY</small></span></a><span>Made with care for our campus community.</span><a href="#home">Back to top ↑</a></footer>

      {toast && <div className={`toast toast-${toast.tone}`} role="status"><span>{toast.tone === 'error' ? '!' : toast.tone === 'warning' ? '⚠' : '✓'}</span>{toast.message}</div>}

      {modal && <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setModal(''); }}>
        <section className="modal-card" role="dialog" aria-modal="true" aria-labelledby="modal-title">
          <button className="modal-close" onClick={() => setModal('')} aria-label="Close dialog">×</button>
          {modal === 'login' && <>
            <p className="eyebrow">WELCOME TO LOSTCONNECT</p><h2 id="modal-title">Sign in to your campus account</h2><p className="modal-description">Use your university email to report belongings and manage claims.</p>
            <form className="form-stack" onSubmit={handleLogin}>
              <Field label="Campus email"><input name="email" type="email" autoComplete="username" placeholder="name@university.edu" required /></Field>
              <Field label="Password"><input name="password" type="password" autoComplete="current-password" required /></Field>
              <button className="button button-primary button-wide" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
            </form>
            <div className="catalog-footer">
              <button className="text-button" onClick={() => setModal('forgot-password')}>Forgot password?</button>
              <button className="text-button" onClick={() => setModal('resend-verification')}>Resend verification email</button>
              <button className="text-button" onClick={() => setModal('register')}>Create student account</button>
            </div>
          </>}

          {modal === 'register' && <>
            <p className="eyebrow">CAMPUS ACCOUNT</p><h2 id="modal-title">Create a student account</h2><p className="modal-description">Use your university email. You’ll need to verify it before signing in.</p>
            <form className="form-stack" onSubmit={handleRegister}>
              <Field label="Full name"><input name="name" autoComplete="name" minLength="2" maxLength="120" required /></Field>
              <Field label="University email"><input name="email" type="email" autoComplete="email" required /></Field>
              <Field label="Password (12-72 UTF-8 bytes, upper/lowercase and number)"><input name="password" type="password" autoComplete="new-password" minLength="12" maxLength="72" required /></Field>
              <button className="button button-primary button-wide" disabled={busy}>{busy ? 'Creating account…' : 'Register'}</button>
            </form>
            <button className="text-button" onClick={() => setModal('login')}>Back to sign in</button>
          </>}

          {modal === 'forgot-password' && <>
            <p className="eyebrow">ACCOUNT RECOVERY</p><h2 id="modal-title">Reset your password</h2><p className="modal-description">If the account is eligible, we’ll email a reset link.</p>
            <form className="form-stack" onSubmit={handleForgotPassword}>
              <Field label="University email"><input name="email" type="email" autoComplete="email" required /></Field>
              <button className="button button-primary button-wide" disabled={busy}>{busy ? 'Sending…' : 'Send reset link'}</button>
            </form>
            <button className="text-button" onClick={() => setModal('login')}>Back to sign in</button>
          </>}

          {modal === 'resend-verification' && <>
            <p className="eyebrow">VERIFY YOUR ACCOUNT</p><h2 id="modal-title">Resend verification email</h2><p className="modal-description">If the account can be verified, we’ll send a new link.</p>
            <form className="form-stack" onSubmit={handleResendVerification}>
              <Field label="University email"><input name="email" type="email" autoComplete="email" required /></Field>
              <button className="button button-primary button-wide" disabled={busy}>{busy ? 'Sending…' : 'Resend link'}</button>
            </form>
            <button className="text-button" onClick={() => setModal('login')}>Back to sign in</button>
          </>}

          {modal === 'reset-password' && <>
            <p className="eyebrow">ACCOUNT RECOVERY</p><h2 id="modal-title">Choose a new password</h2>
            <form className="form-stack" onSubmit={handleResetPassword}>
              <Field label="New password (12-72 UTF-8 bytes, upper/lowercase and number)"><input name="password" type="password" autoComplete="new-password" minLength="12" maxLength="72" required /></Field>
              <button className="button button-primary button-wide" disabled={busy}>{busy ? 'Updating…' : 'Reset password'}</button>
            </form>
          </>}

          {modal === 'staff-invite' && user?.role === 'admin' && <>
            <p className="eyebrow">PERSONNEL ACCESS</p><h2 id="modal-title">Invite authorized personnel</h2>
            <p className="modal-description">Only administrators can invite security staff or another administrator. They’ll set their password through the email link.</p>
            <form className="form-stack" onSubmit={handleStaffInvite}>
              <Field label="Full name"><input name="name" autoComplete="name" minLength="2" maxLength="120" required /></Field>
              <Field label="University email"><input name="email" type="email" autoComplete="email" required /></Field>
              <Field label="Role"><select name="role" value={staffInviteRole} onChange={event => setStaffInviteRole(event.target.value)}><option value="security">Security staff</option><option value="admin">Administrator</option></select></Field>
              {staffInviteRole === 'security' && <Field label="Security badge ID"><input name="badgeId" minLength="1" maxLength="100" required /></Field>}
              <button className="button button-primary button-wide" disabled={busy}>{busy ? 'Sending invitation…' : 'Send invitation'}</button>
            </form>
            {staffInviteMessage && <p className="section-description" role="status">{staffInviteMessage}</p>}
          </>}

          {(modal === 'report-lost' || modal === 'report-found') && <>
            <p className="eyebrow">{modal === 'report-lost' ? 'HELP US FIND IT' : 'HELP IT FIND ITS WAY HOME'}</p><h2 id="modal-title">{modal === 'report-lost' ? 'Report a lost item' : 'Report a found item'}</h2><p className="modal-description">{modal === 'report-lost' ? 'We’ll look for similar items in the campus catalog.' : 'Thank you for keeping a campus belonging safe.'}</p>
            <form className="form-stack" onSubmit={event => submitReport(event, modal === 'report-lost' ? 'lost' : 'found')}>
              <Field label="Item name"><input name="title" placeholder="e.g. Blue water bottle" required /></Field>
              <div className="form-row"><Field label="Category"><select name="category" required>{categories.map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></Field><Field label={modal === 'report-lost' ? 'Approximate location' : 'Where did you find it?'}><input name="location" placeholder="Type a building, floor, or nearby landmark" list="campus-location-suggestions" autoComplete="off" required /><datalist id="campus-location-suggestions">{locations.map(place => <option key={place} value={place} />)}{['Central Library', 'Central Block', 'Block IV', 'Audi Block', 'Engineering Block', 'Sports Complex'].map(place => <option key={place} value={place} />)}</datalist></Field></div>
              {modal === 'report-lost' ? <>
                <div className="form-row"><Field label="Date (optional)"><input name="lostDate" type="date" /></Field><Field label="Time (optional)"><input name="lostTime" type="time" /></Field></div>
                <Field label="Contact email"><input name="contactEmail" type="email" defaultValue={user?.email || ''} /></Field>
              </> : <>
                <Field label="Where is it being held?"><select name="custodyLocation"><option value="security">Central Security Desk (Room 104)</option><option value="reception">Department reception desk</option><option value="finder">With me for safekeeping</option></select></Field>
                <div className="form-row"><Field label="Your name"><input name="finderName" defaultValue={user?.name || ''} /></Field><Field label="Contact email"><input name="finderEmail" type="email" defaultValue={user?.email || ''} /></Field></div>
              </>}
              <Field label="Description and distinguishing details"><textarea name="description" rows="3" placeholder="Color, brand, marks, or other identifying details" required /></Field>
              <Field label="Photo (optional)"><input name="photo" type="file" accept="image/png,image/jpeg,image/webp,image/gif" /></Field>
              {modal === 'report-found' && <fieldset className="challenge-box"><legend>Owner verification questions (all required)</legend><span>Set three details only the item’s owner is likely to know. Claimants must answer all three correctly.</span>{[0, 1, 2].map(index => <div className="form-stack" key={index}><Field label={`Question ${index + 1}`}><input name={`challengeQuestion${index}`} placeholder="A detail only the owner would know" minLength="3" maxLength="500" required /></Field><Field label={`Answer ${index + 1}`}><input name={`challengeAnswer${index}`} placeholder="Keep this answer out of the public description" minLength="3" maxLength="200" required /></Field></div>)}</fieldset>}
              <button className="button button-primary button-wide" disabled={busy}>{busy ? 'Submitting…' : 'Submit report'}</button>
            </form>
          </>}

          {modal === 'details' && selectedItem && <>
            <p className="eyebrow">{categoryName(selectedItem.category)} <span className="eyebrow-separator">·</span> {selectedItem.itemCode}</p><h2 id="modal-title">{selectedItem.title}</h2>
            {selectedItem.photoUrl && <img className="detail-photo" src={selectedItem.photoUrl} alt={selectedItem.title} />}
            <div className="detail-facts"><span>⌖ {selectedItem.location}</span><span>◷ {dateLabel(selectedItem.date || selectedItem.createdAt)}</span><span>✓ {selectedItem.custodyLocation}</span></div>
            <p className="detail-description">{selectedItem.description}</p>
            <div className="challenge-box"><strong>Owner verification</strong><span>{challengeQuestions.length === 3 ? 'Answer all three owner-set questions correctly to submit a claim.' : 'This item does not have the three required verification questions and cannot be claimed online.'}</span></div>
            <button className="button button-primary button-wide" onClick={() => requireSignIn('claim')} disabled={challengeQuestions.length !== 3}>Claim this item</button>
            <div className="catalog-footer">
              <button className="button button-outline" onClick={() => setModal('edit-item')}>Edit item</button>
              {selectedItem.status !== 'returned' && <button className="button button-outline" onClick={markItemReturned} disabled={busy}>Mark returned</button>}
              <button className="text-button" onClick={deleteFoundItem} disabled={busy}>Delete item</button>
            </div>
          </>}

          {modal === 'edit-item' && selectedItem && <>
            <p className="eyebrow">CATALOG MANAGEMENT</p><h2 id="modal-title">Edit found item</h2>
            <form className="form-stack" onSubmit={updateFoundItem}>
              <Field label="Item name"><input name="title" defaultValue={selectedItem.title} required /></Field>
              <div className="form-row">
                <Field label="Category"><select name="category" defaultValue={selectedItem.category} required>{categories.map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></Field>
                <Field label="Location"><input name="location" defaultValue={selectedItem.location} required /></Field>
              </div>
              <Field label="Custody location"><input name="custodyLocation" defaultValue={selectedItem.custodyLocation || ''} /></Field>
              <Field label="Description"><textarea name="description" rows="3" defaultValue={selectedItem.description} required /></Field>
              <Field label="Replace photo (optional)"><input name="photo" type="file" accept="image/png,image/jpeg,image/webp,image/gif" /></Field>
              <button className="button button-primary button-wide" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
            </form>
          </>}

          {modal === 'claim' && selectedItem && <>
            <p className="eyebrow">VERIFY YOUR OWNERSHIP</p><h2 id="modal-title">Claim {selectedItem.title}</h2><p className="modal-description">Answer all three questions correctly to submit your claim. Proof of ownership is optional.</p>
            {challengeQuestions.length === 3 ? <form className="form-stack" onSubmit={submitClaim}>{challengeQuestions.map((prompt, index) => <Field label={prompt} key={index}><input name={`challengeAnswer${index}`} minLength="3" maxLength="200" required /></Field>)}<Field label="Proof of ownership (optional)"><textarea name="proofDetails" rows="3" placeholder="Optional: serial number, unique marks, or item contents" maxLength="3000" /></Field><button className="button button-primary button-wide" disabled={busy}>{busy ? 'Checking answers…' : 'Submit claim'}</button></form> : <div className="challenge-box"><strong>Claim unavailable</strong><span>Three ownership questions are not configured for this item.</span></div>}
          </>}

          {modal === 'pass' && claimPass && <><p className="eyebrow">OFFLINE PICKUP PASS</p><h2 id="modal-title">Your claim is ready.</h2><p className="modal-description">Keep this code and present it with your campus ID at the desk.</p><div className="pass-code">{claimPass.claimCode}</div><div className="pass-details"><strong>Pickup location</strong><span>{claimPass.custodyDesk}</span><p>{claimPass.instructions}</p></div><button className="button button-primary button-wide" onClick={() => setModal('')}>Done</button></>}
        </section>
      </div>}
    </div>
  );
}

export default App;
