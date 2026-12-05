import { canSeePayroll, canUsePlacements } from '../utils/access';
import { useNames } from '../context/NamesContext';
import { fullName } from '../utils/people';
import Guilloche from '../components/Guilloche';
import AssignmentReviewDialog from '../components/AssignmentReviewDialog';
import { RequestReviewContext, CourseReviewContext } from '../context/RequestReviewContext';
import CourseReviewDialog from '../components/CourseReviewDialog';
import NotificationCard from '../components/NotificationCard';
import '../styles/_notificationCard.scss';
import { useContext, useState, useEffect, useRef } from 'react';
import { NavLink, Link, useNavigate, useLocation, useOutlet } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import { Brand, initials } from '../components/WorkspaceUI';
import { MotionRegion, MotionSurface } from '../components/WorkspaceMotion';
import { AnimatePresence } from 'framer-motion';
import { LayoutDashboard, BookOpen, Users, Wallet, Settings2, ScrollText, LogOut, Bell, ChevronRight, Menu, X, Check, Search, UserRound, PanelLeftClose, GraduationCap, ClipboardCheck } from 'lucide-react';
import axios from 'axios';
import { toast } from 'react-hot-toast';

const pageNames = { '/logs':'Activity log', '/': 'Overview', '/notifications': 'Notifications', '/courses': 'Courses', '/students': 'Students', '/tests': 'Tests', '/employees': 'Employees', '/instructors': 'Employees', '/finances': 'Finance', '/finances/income': 'Finance / Income', '/finances/payroll': 'Finance / Payroll', '/users': 'Team & access', '/profile': 'My profile', '/register-user': 'Invite a colleague' };
const plainText = (html = '') => new DOMParser().parseFromString(html, 'text/html').body.textContent || '';

export default function DashboardLayout() {
  const { nameOf, withNames } = useNames();
  const { user, logout } = useContext(AuthContext);
  const navigate = useNavigate();
  const location = useLocation();
  const outlet = useOutlet();
  const [notifications, setNotifications] = useState([]);
  const [reviewRequest, setReviewRequest] = useState(null);
  const reviewLoad = useRef(0);
  const [unreadTotal, setUnreadTotal] = useState(0);
  // Sidebar badge counts: requests to review, branch money to check.
  const [attention, setAttention] = useState(null);
  const [showNotifications, setShowNotifications] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [search, setSearch] = useState('');
  const notificationRef = useRef(null);
  const searchRef = useRef(null);
  const sidebarRef = useRef(null);
  const menuRef = useRef(null);
  const isManager = ['admin', 'mod'].includes(user.role);

  useEffect(() => {
    let alive = true;
    const fetchNotifications = () => {
      // The dropdown shows only what still needs you: requests waiting for a decision, and unread answers and new
      // courses. Everything else stays on the Notifications page.
      Promise.all([axios.get('/notifications/history', { params: { status: 'PENDING' } }), axios.get('/notifications/history', { params: { unread: true } })])
        .then(([waiting, unread]) => {
          if (!alive) return;
          const seen = new Set(), items = [];
          for (const n of [...waiting.data.items, ...unread.data.items])
            if (!seen.has(n.id) && (n.status === 'PENDING' || ['RESULT', 'NEW_COURSE'].includes(n.action) || !n.isResolved)) { seen.add(n.id); items.push(n); }
          items.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
          setNotifications(items);
          setUnreadTotal(unread.data.unread);
        })
        .catch(() => {});
      axios.get('/attention').then(({ data }) => { if (alive) setAttention(data); }).catch(() => {});
    };
    fetchNotifications();
    window.addEventListener('notifications-updated', fetchNotifications);
    window.addEventListener('assignments-updated', fetchNotifications);
    const interval = setInterval(fetchNotifications, 30000);
    return () => { alive = false; clearInterval(interval); window.removeEventListener('notifications-updated', fetchNotifications); window.removeEventListener('assignments-updated', fetchNotifications); };
  }, [user]);
  useEffect(() => { setMobileOpen(false); setShowNotifications(false); }, [location.pathname]);
  useEffect(() => {
    const dismiss = e => { if (!notificationRef.current?.contains(e.target)) setShowNotifications(false); };
    const keyboard = e => {
      if (e.key === 'Escape') { setMobileOpen(false); setShowNotifications(false); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !document.querySelector('[role="dialog"]')) { e.preventDefault(); searchRef.current?.focus(); }
    };
    document.addEventListener('mousedown', dismiss);
    document.addEventListener('keydown', keyboard);
    return () => { document.removeEventListener('mousedown', dismiss); document.removeEventListener('keydown', keyboard); };
  }, []);
  useEffect(() => {
    if (!mobileOpen) return;
    const main = document.querySelector('.workspace-body');
    const wasInert = main.inert;
    const oldOverflow = document.body.style.overflow;
    main.inert = true;
    document.body.style.overflow = 'hidden';
    sidebarRef.current.querySelector('a, button')?.focus();
    const trap = e => {
      if (e.key !== 'Tab') return;
      const controls = [...sidebarRef.current.querySelectorAll('a, button')].filter(el => el.getClientRects().length);
      if (e.shiftKey && document.activeElement === controls[0]) { e.preventDefault(); controls.at(-1).focus(); }
      if (!e.shiftKey && document.activeElement === controls.at(-1)) { e.preventDefault(); controls[0].focus(); }
    };
    document.addEventListener('keydown', trap);
    return () => { main.inert = wasInert; document.body.style.overflow = oldOverflow; document.removeEventListener('keydown', trap); menuRef.current?.focus(); };
  }, [mobileOpen]);

  const unread = unreadTotal;
  const navCount = to => to === '/tests' ? attention?.unplacedTests || 0 : to === '/courses' ? attention?.pendingApprovals || 0 : to === '/finances' ? (attention?.moneyChecks?.unchecked.count || 0) + (attention?.moneyChecks?.changed.count || 0) : 0;
  const nav = [{ to: '/', name: 'Overview', icon: LayoutDashboard, color: '#60a5fa' }, { to: '/courses', name: 'Courses', icon: BookOpen, color: '#a78bfa' }, { to: '/students', name: 'Students', icon: GraduationCap, color: '#34d399' }, ...(canUsePlacements(user) ? [{ to: '/tests', name: 'Tests', icon: ClipboardCheck, color: '#f472b6' }] : []), ...(isManager ? [{ to: '/employees', name: 'Employees', icon: Users, color: '#22d3ee' }, { to: '/finances', name: 'Finance', icon: Wallet, color: '#fbbf24' }] : [])];
  const openRequestReview = async id => {
    if (!canSeePayroll(user)) return;
    const load = ++reviewLoad.current;
    setShowNotifications(false);
    try {
      const { data } = await axios.get(`/assignments/${id}`);
      if (load === reviewLoad.current) setReviewRequest(data);
    } catch (error) {
      if (load === reviewLoad.current) toast.error(error.response?.data?.error || 'Could not open this request.');
      window.dispatchEvent(new Event('notifications-updated'));
    }
  };
  const [courseReview, setCourseReview] = useState(null);
  const openCourseReview = cycleId => { if (canSeePayroll(user)) { setShowNotifications(false); setCourseReview(cycleId); } };
  const openNotification = async n => {
    if (!n.isRead) {
      try { await axios.put(`/notifications/${n.id}/read`); setUnreadTotal(value => Math.max(0, value - 1)); setNotifications(prev => prev.map(item => item.id === n.id ? { ...item, isRead: true } : item)); }
      catch { toast.error('Could not mark notification as read'); }
    }
    if (canSeePayroll(user) && n.action === 'REVIEW' && n.status === 'PENDING') openCourseReview(n.relatedId);
    else if (canSeePayroll(user) && n.status === 'PENDING' && !['CYCLE', 'COURSE'].includes(n.request?.kind)) await openRequestReview(n.relatedId);
    else navigate('/courses/cycles', { state: { search: n.request?.course?.name || '' } });
    setShowNotifications(false);
  };
  const searchCourses = e => {
    e.preventDefault();
    if (!search.trim()) return;
    navigate('/courses/cycles', { state: { search: search.trim() } });
    setSearch('');
  };

  return <RequestReviewContext.Provider value={openRequestReview}><CourseReviewContext.Provider value={openCourseReview}><div className="workspace">
    <a className="skip-link" href="#main-content">Skip to content</a>
    {mobileOpen && <button className="sidebar-scrim" aria-label="Close navigation" onClick={() => setMobileOpen(false)} />}
    <aside ref={sidebarRef} className={`sidebar ${mobileOpen ? 'is-open' : ''}`} aria-label="Main navigation">
      <div className="sidebar-texture" aria-hidden="true"><Guilloche className="sidebar-guilloche" /></div>
      <div className="sidebar-brand"><Link to="/" aria-label="AAST Course Management overview"><Brand inverse /></Link><button className="icon-button sidebar-close" aria-label="Close menu" onClick={() => setMobileOpen(false)}><PanelLeftClose size={20} /></button></div>
      <div className="nav-section-label">Workspace</div>
      <nav className="side-nav">{nav.map(({ to, name, icon: Icon, color }) => <NavLink key={to} to={to} end={to === '/'} style={{ '--nav-color': color }} className={({ isActive }) => `side-link ${isActive ? 'active' : ''}`}><Icon size={19} strokeWidth={1.8} /><span>{name}</span>{navCount(to) > 0 ? <span className="nav-count" aria-label={`${navCount(to)} need attention`}>{navCount(to) > 99 ? '99+' : navCount(to)}</span> : to === '/finances' && <span className="nav-tag">EGP</span>}</NavLink>)}</nav>
      <div className="nav-section-label administration-label">Settings</div>
      <nav className="side-nav">{isManager && <NavLink to="/users" style={{ '--nav-color': '#c4b5fd' }} className={({ isActive }) => `side-link ${isActive ? 'active' : ''}`}><Settings2 size={19} strokeWidth={1.8} />Team & access</NavLink>}<NavLink to="/profile" style={{ '--nav-color': '#93c5fd' }} className={({ isActive }) => `side-link ${isActive ? 'active' : ''}`}><UserRound size={19} strokeWidth={1.8} />My profile</NavLink>{canSeePayroll(user)&&<NavLink to="/logs" style={{ '--nav-color': '#fb923c' }} className={({isActive})=>`side-link ${isActive?'active':''}`}><ScrollText size={19} strokeWidth={1.8}/>Activity log</NavLink>}</nav>
      <div className="sidebar-bottom">
        <div className="account-row"><Link to="/profile" className="account-link"><span className="avatar">{initials(fullName(user))}</span><span className="account-name">{fullName(user)}<small>{user.role === 'mod' ? 'Moderator' : user.role === 'admin' ? 'Administrator' : 'User'}</small></span></Link></div><button className="sidebar-logout" onClick={async () => { try { await logout(); } catch { toast.error('The sign-out activity could not be recorded.'); } finally { navigate('/login'); } }}><LogOut size={18} /><span>Sign out</span></button>
      </div>
    </aside>
    <div className="workspace-body">
      <header className="topbar">
        <div className="breadcrumb"><button ref={menuRef} className="icon-button mobile-menu" aria-label="Open navigation" aria-expanded={mobileOpen} onClick={() => setMobileOpen(!mobileOpen)}><Menu size={21} /></button><span>Workspace</span><ChevronRight size={14} /><strong>{pageNames[location.pathname] || (location.pathname.startsWith('/courses/') ? 'Cycles' : 'Finance')}</strong></div>
        <form className="global-search" onSubmit={searchCourses}><Search size={17} /><input ref={searchRef} aria-label="Search workspace courses" placeholder="Find a cycle…" value={search} onChange={e => setSearch(e.target.value)} /><kbd>Ctrl K</kbd></form>
        <div className="topbar-right"><div className="notification-anchor" ref={notificationRef}>
          {<button className={`icon-button notification-trigger ${showNotifications ? 'selected' : ''}`} aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`} aria-expanded={showNotifications} onClick={() => setShowNotifications(!showNotifications)}><Bell size={20} strokeWidth={1.8} />{unread > 0 && <span className="notification-count" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}</button>}
          <AnimatePresence>{showNotifications && <MotionSurface key="notifications" exit={{ opacity: 0, y: -3 }} className="notification-panel" aria-label="Notifications"><div className="panel-heading"><h3>Your updates {unread > 0 && <span className="count-chip">{unread}</span>}</h3><button className="icon-button" aria-label="Close notifications" onClick={() => setShowNotifications(false)}><X size={17} /></button></div>{unread > 0 && <button className="text-button mark-read" onClick={async () => { try { await axios.put('/notifications/read-all'); setUnreadTotal(0); setNotifications(prev => prev.map(n => ({ ...n, isRead: true }))); } catch { toast.error('Could not update notifications'); } }}><Check size={15} />Mark all as read</button>}<div className="notification-list">{notifications.length ? notifications.slice(0, 5).map(n => <button key={n.id} className={`notification-item notif-item ${!n.isRead ? 'unread' : ''}`} onClick={() => openNotification(n)}><NotificationCard n={n} compact /></button>) : <div className="empty-state"><span className="empty-icon"><Bell size={28} /></span><h3>Nothing waiting for you</h3><p>Decided requests and older updates are on the Notifications page.</p></div>}</div><Link className="notification-view-all" to="/notifications" onClick={() => setShowNotifications(false)}>View all notifications<ChevronRight size={16} /></Link></MotionSurface>}</AnimatePresence>
        </div><Link className="top-avatar" to="/profile" aria-label="My profile">{initials(fullName(user))}</Link></div>
      </header>
      <main id="main-content" className="workspace-main"><MotionRegion transitionKey={location.pathname === '/finances' || location.pathname.startsWith('/finances/') ? '/finances' : location.pathname} className="page-transition">{outlet}</MotionRegion></main>
      <footer className="workspace-footer"><span><span className="footer-dot" />AAST Course Management</span><span>A little clarity. A better workday.</span></footer>
    </div>
  </div><AnimatePresence>{reviewRequest && <AssignmentReviewDialog key={reviewRequest.id} request={reviewRequest} onClose={() => setReviewRequest(null)} />}</AnimatePresence><AnimatePresence>{courseReview && <CourseReviewDialog key={courseReview} cycleId={courseReview} onClose={() => setCourseReview(null)} />}</AnimatePresence></CourseReviewContext.Provider></RequestReviewContext.Provider>;
}


