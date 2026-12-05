import { canSeePayroll, branchScopeOf } from '../utils/access';
import { allowsNoLevel } from '../utils/levels';
import { getCourseBranch, setCourseBranch } from '../utils/courseBranch';
import DateInput from '../components/DateInput';
import EnrollmentRemovalFields from '../components/EnrollmentRemovalFields';
import CycleScheduleFields from '../components/CycleScheduleFields';
import '../styles/_cycleDetails.scss';
import AssignmentReviewDialog from '../components/AssignmentReviewDialog';
import PermanentDeleteDialog from '../components/PermanentDeleteDialog';
import BulkDeleteDialog from '../components/BulkDeleteDialog';
import CycleImportDialog from '../components/CycleImportDialog';
import ExcelExportButton from '../components/ExcelExportButton';
import EnrollmentDialog from '../components/EnrollmentDialog';
import { AnimatePresence } from 'framer-motion';
import { MotionRegion, MotionTab } from '../components/WorkspaceMotion';
import Dialog from '../components/Dialog';
import { useState, useEffect, useContext, useRef } from 'react';
import axios from 'axios';
import { useLocation, useNavigate, useParams, Link } from 'react-router-dom';
import { LayoutGrid, List, ChevronRight, FileSpreadsheet, Link2, Table, Layers, PlayCircle, CircleCheck, Wallet, HandCoins, Hourglass } from 'lucide-react';
import SheetView from '../components/courses/SheetView';
import { takeJustAdded } from '../utils/justAdded';
import CycleDetailsModal from '../components/courses/CycleDetailsModal';
import { PageHeading, EmptyState } from '../components/WorkspaceUI';
import { Plus, Edit2, Trash2, Archive, BookOpen, X, CheckCircle, Search } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { AuthContext } from '../context/AuthContext';
import { BRANCHES, BRANCH_OPTIONS, ALL_BRANCH_OPTIONS } from '../Constants';
import CustomFilterDropdown from '../components/CustomFilterDropdown';
import CourseRows from '../components/courses/CourseRows';
import CourseTile from '../components/courses/CourseTile';
import { SECTIONS, SectionHero } from '../components/courses/CourseSection';
import { useSuggestedRate } from '../utils/useSuggestedRate';
import RateSuggestion from '../components/RateSuggestion';
import EmployeeChoice from '../components/EmployeeChoice';
import { TuitionChoice, needsChoice } from '../components/pending/PendingParts';
const Courses = () => {
  const {
    user
  } = useContext(AuthContext);
  const { courseId: parentId } = useParams();
  // Hourly rates are payroll: users and branch mods request teaching-team changes instead.
  const payrollAccess = canSeePayroll(user);
  // Branch mods work in their own branch only.
  const branchScope = branchScopeOf(user);
  // Branch mods: their branch; users: their own branches; everyone else: all branches.
  const branchOptions = branchScope ? BRANCH_OPTIONS.filter(o => o.value === branchScope) : user.role === 'user' ? BRANCH_OPTIONS.filter(o => String(user.branches || '').split(',').includes(o.value)) : ALL_BRANCH_OPTIONS;
  const dataRequest = useRef(0);
  const [importOpen, setImportOpen] = useState(false);
  const [parentCourse, setParentCourse] = useState(null);
  // New cycles can only go to branches the umbrella is open for.
  const umbrellaOpen = parentCourse ? parentCourse.allowedBranches || [] : [];
  const createBranchOptions = branchOptions.filter(o => umbrellaOpen.includes(o.value));
  // Cycle names: "<umbrella> <level> - <start month year>".
  const namePreview = (level, start) => parentCourse && (level || allowsNoLevel(parentCourse.name)) && start ? `${parentCourse.name}${level ? ' ' + level : ''} - ${new Date(start + 'T12:00:00Z').toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })}` : '';
  const openCreate = () => { resetForm(); setName(''); setBranch(createBranchOptions[0]?.value || ''); setIsAddModalOpen(true); };
  const location = useLocation();
  // "All group cycles" / "All private cycles" from a section page.
  const [section] = useState(() => (['group', 'private'].includes(location.state?.section) ? location.state.section : ''));
  const navigate = useNavigate();
  const [expandedCourse, setExpandedCourse] = useState(null);
  // List view by default; each person's choice is remembered on their browser.
  const [view, setView] = useState(() => { try { return localStorage.getItem('aast-course-view') === 'grid' ? 'grid' : 'list'; } catch { return 'list'; } });
  // Private cycles, for admins and the main mod: the employee sheet view by default (remembered separately).
  const [privateView, setPrivateView] = useState(() => { try { return localStorage.getItem('aast-private-course-view') || 'sheet'; } catch { return 'sheet'; } });
  const [sheetCycle, setSheetCycle] = useState(null), [sheetRefresh, setSheetRefresh] = useState(0);
  // Cycles just added on this page (or imported just before opening it): shown with the "New" look until the person
  // leaves the page or refreshes. Memory only, never saved.
  const [justAdded, setJustAdded] = useState(takeJustAdded);
  const [sheetFocus, setSheetFocus] = useState(() => justAdded[0] || null);
  const [justAddedExtra, setJustAddedExtra] = useState([]);
  const addJustAdded = ids => { setJustAdded(old => [...ids, ...old.filter(id => !ids.includes(id))]); setSheetFocus(ids[0]); };
  const [loadError, setLoadError] = useState(false);
  const [courses, setCourses] = useState([]);
  // The server pages and filters cycles; tab counts come from the database too.
  const PAGE_SIZE = 24;
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState({});
  const [query, setQuery] = useState('');
  const listParams = useRef({});
  const [instructorsList, setInstructorsList] = useState([]);
  const [loading, setLoading] = useState(true);

  // Modals

  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isAssignModalOpen, setIsAssignModalOpen] = useState(false);
  const [replacementAssignmentId, setReplacementAssignmentId] = useState(null);
  const removalBusy=useRef(false);
  const [removalSaving,setRemovalSaving]=useState(false);
  const [removalOptions,setRemovalOptions]=useState({mode:'KEEP',tuitionReduction:0,bookReduction:0,confirm:false});
  const [selectedCycleIds, setSelectedCycleIds] = useState([]);
  const [dateRangeStart, setDateRangeStart] = useState('');
  const [dateRangeEnd, setDateRangeEnd] = useState('');
  const [bulkDeleteModalOpen, setBulkDeleteModalOpen] = useState(false);
  const [bulkActionBusy, setBulkActionBusy] = useState(false);



  // Edit & Delete

  const [editingCourse, setEditingCourse] = useState(null);
  const [editSaving, setEditSaving] = useState(false);
  const [permanentTarget, setPermanentTarget] = useState(null);
  const [deleteId, setDeleteId] = useState(null);
  const [confirmAction, setConfirmAction] = useState(null);

  // Form states

  const [name, setName] = useState('');
  const [branch, setBranch] = useState(branchScope || BRANCHES[0]);
  const [totalHours, setTotalHours] = useState('');
  const [courseFee, setCourseFee] = useState('');
  const [schedule, setSchedule] = useState({});
  // "Create next level": the cycle it follows, and which of its students carry over (unpaid).
  const [nextFrom, setNextFrom] = useState(null);
  const [details, setDetails] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  // Filter states

  const [filterName, setFilterName] = useState('');
  // Starts from the branch picked on the Courses page, and keeps it in step.
  const [filterBranch, setFilterBranch] = useState(() => (branchScope || (user.role === 'user' && !String(user.branches || '').split(',').includes(getCourseBranch())) ? '' : getCourseBranch()));
  const [filterOnline, setFilterOnline] = useState('');
  useEffect(() => { if (!branchScope) setCourseBranch(filterBranch); }, [filterBranch, branchScope]);
  const [filterStatus, setFilterStatus] = useState(''); // '', 'active', 'finished'

  // Enrollment State

  const [enrollingCourse, setEnrollingCourse] = useState(null);
  const [enrollSession,setEnrollSession]=useState(0);

  // Edit Enrollment State

  const [editingEnrollment, setEditingEnrollment] = useState(null);
  const [editFeeType, setEditFeeType] = useState('standard');
  const [editCustomFee, setEditCustomFee] = useState('');

  // Noticeable Warning for Removing Paid Student

  const [removingEnrollment, setRemovingEnrollment] = useState(null);

  // Assign state

  const [assignCourseId, setAssignCourseId] = useState(null);
  const [newInstructorId,setNewInstructorId]=useState(''),[newInstructorRate,setNewInstructorRate]=useState('');
  const [selectedInstructorId, setSelectedInstructorId] = useState('');
  const [hourlyRate, setHourlyRate] = useState('');
  // The employee's usual rate for this course fills the rate box as a suggestion (admins and the main mod).
  const newRateSuggestion = useSuggestedRate({ enabled: payrollAccess && isAddModalOpen, instructorId: newInstructorId, umbrellaId: nextFrom ? nextFrom.parentCourseId : parentId, value: newInstructorRate, setValue: setNewInstructorRate });
  const assignRateSuggestion = useSuggestedRate({ enabled: payrollAccess && isAssignModalOpen, instructorId: selectedInstructorId, cycleId: assignCourseId, value: hourlyRate, setValue: setHourlyRate });

  // Review State

  const [reviewingAssignment, setReviewingAssignment] = useState(null);

  // Finish state

  const [finishingCourse, setFinishingCourse] = useState(null);
  const [finishTotalHours, setFinishTotalHours] = useState('');
  const [instructorHours, setInstructorHours] = useState({});
  // Completing a cycle: closed employees keep their hours; one open employee gets the hours left.
  const startHours = (course, ih) => {
    const open = course.instructors.filter(ci => !ci.closedAt);
    const closedSum = course.instructors.filter(ci => ci.closedAt).reduce((n, ci) => n + Number(ci.hoursTaught || 0), 0);
    course.instructors.forEach(ci => {
      ih[ci.id] = ci.closedAt ? String(ci.hoursTaught) : open.length === 1 && course.totalHours ? String(Math.round((course.totalHours - closedSum) * 100) / 100) : '';
    });
  };
  const fetchData = async () => {
    const request = ++dataRequest.current;
    setLoadError(false);
    try {
      const [coursesRes, instructorsRes, parentRes] = await Promise.all([axios.get('/cycles', { params: listParams.current }), axios.get('/instructors', { params: { picker: 1 } }), parentId ? axios.get('/courses/' + parentId) : Promise.resolve({ data: null })]);
      if (request !== dataRequest.current) return;
      setParentCourse(parentRes.data);
      if (parentRes.data?.archivedAt) setFilterStatus('archived');
      const pages = Math.max(1, Math.ceil(coursesRes.data.total / PAGE_SIZE));
      if (coursesRes.data.page > pages) { setPage(pages); return; }
      setCourses(coursesRes.data.rows);
      setTotal(coursesRes.data.total);
      setCounts(coursesRes.data.counts);
      setInstructorsList(instructorsRes.data);
      setSheetRefresh(n => n + 1);
    } catch (error) {
      if (request !== dataRequest.current) return;
      setLoadError(true);
      toast.error('Could not load cycles. Please try again.');
    } finally {
      if (request === dataRequest.current) setLoading(false);
    }
  };
  listParams.current = { parentCourseId: parentId, section: !parentId && section ? section : undefined, page, pageSize: PAGE_SIZE, search: query || undefined, branch: filterBranch || undefined, online: filterOnline || undefined, status: filterStatus || undefined };
  useEffect(() => {
    const t = setTimeout(() => setQuery(filterName.trim()), 300);
    return () => clearTimeout(t);
  }, [filterName]);
  useEffect(() => { setPage(1); setSelectedCycleIds([]); }, [query, filterBranch, filterOnline, filterStatus, parentId, section]);
  useEffect(() => {
    fetchData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parentId, section, page, query, filterBranch, filterOnline, filterStatus]);
  // Just-added cycles that are not on the page shown (another page, another tab or filter) are pinned on top.
  useEffect(() => {
    const missing = justAdded.filter(id => !courses.some(c => c.id === id));
    if (!missing.length) { setJustAddedExtra([]); return; }
    let alive = true;
    axios.get('/cycles', { params: { ids: missing.join(','), pageSize: 100 } })
      .then(({ data }) => { if (alive) setJustAddedExtra(data.rows || []); })
      .catch(() => { if (alive) setJustAddedExtra([]); });
    return () => { alive = false; };
  }, [justAdded, courses]);
  // Another umbrella or section is another page: the "New" look does not carry over.
  const scopeKey = useRef(parentId + ':' + section);
  useEffect(() => {
    if (scopeKey.current === parentId + ':' + section) return;
    scopeKey.current = parentId + ':' + section;
    setJustAdded([]); setSheetFocus(null);
  }, [parentId, section]);
  // Right after adding: mark it new, make sure the sheet can show it, then bring it into view.
  const showJustAdded = (ids, branch) => {
    addJustAdded(ids);
    if (shownView === 'sheet') {
      setFilterName(''); setFilterStatus(''); setFilterOnline(''); setDateRangeStart(''); setDateRangeEnd('');
      if (filterBranch && branch && filterBranch !== branch) setFilterBranch(branch);
    }
    setTimeout(() => document.querySelector('.is-just-added')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 700);
  };
  // After any change, the cycle open from the sheet reloads too.
  useEffect(() => {
    if (!sheetCycle?.id || !sheetRefresh) return;
    axios.get('/cycles/' + sheetCycle.id).then(({ data }) => setSheetCycle(data)).catch(() => setSheetCycle(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheetRefresh]);
  useEffect(() => {
    const refreshAssignments = () => fetchData();
    window.addEventListener('assignments-updated', refreshAssignments);
    return () => window.removeEventListener('assignments-updated', refreshAssignments);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Pre-fills the create form from a cycle: level + 1, same branch, room, time, employee, fee and students.
  // Students waiting for that next level (Students -> Pending students) are ticked and marked "waiting"; the others
  // in the course are listed but not ticked.
  const handleNextLevel = async course => {
    resetForm();
    let waiting = [];
    try {
      const { data } = await axios.get('/pending');
      waiting = data.waiting.filter(w => w.parentCourseId === course.parentCourseId && w.branch === course.branch && w.level === (course.cycleNumber == null ? null : course.cycleNumber + 1));
    } catch { /* the list still opens without them */ }
    const pending = waiting.map(w => ({ key: 'p:' + w.id, pendingId: w.id, studentId: w.studentId, name: w.student.name, paid: w.payment?.status === 'HELD' ? w.payment.amount : 0, plan: w.plan }));
    const students = (course.enrollments || []).filter(e => !e.deletedAt && !e.student?.deletedAt && !e.financialArchivedAt && !waiting.some(w => w.studentId === e.student.id)).map(e => ({ id: e.student.id, name: e.student.name }));
    setNextFrom({ id: course.id, name: course.name, parentCourseId: course.parentCourseId, umbrellaName: course.parentCourse?.name, students, chosen: [], pending, chosenPending: pending.map(i => i.key), choices: {} });
    setName(course.cycleNumber == null ? '' : String(course.cycleNumber + 1));
    setBranch(course.branch);
    setDetails(course.details || '');
    setSchedule({ isOnline: Boolean(course.isOnline), venue: course.venue || '', classStartTime: course.classStartTime || '', classEndTime: course.classEndTime || '' });
    setTotalHours(course.totalHours ?? '');
    setCourseFee(course.courseFee ?? '');
    const lead = course.instructors?.[0];
    if (lead && payrollAccess) { setNewInstructorId(lead.instructorId); setNewInstructorRate(lead.hourlyRate ?? ''); }
    setExpandedCourse(null);
    setIsAddModalOpen(true);
  };
  // From Students -> Pending students: a new course for the chosen students. It can follow the course they came from
  // (or another earlier one of this umbrella and branch), or start fresh.
  const openFromPending = async fp => {
    resetForm();
    let earlier = [];
    try {
      const { data } = await axios.get('/cycles', { params: { parentCourseId: fp.umbrellaId, branch: fp.branch, pageSize: 100 } });
      earlier = (data.rows || []).map(c => ({ id: c.id, name: c.name }));
    } catch { /* only the courses they came from are offered */ }
    const options = [...fp.linkOptions, ...earlier.filter(c => !fp.linkOptions.some(o => o.id === c.id))];
    setNextFrom({ id: fp.linkOptions[0]?.id || '', name: '', parentCourseId: fp.umbrellaId, umbrellaName: parentCourse?.name, students: [], chosen: [], pending: fp.items, chosenPending: fp.items.map(i => i.key), choices: {}, linkOptions: options, fromPending: true });
    setName(fp.level === '' || fp.level == null ? '' : String(fp.level));
    setBranch(fp.branch);
    setIsAddModalOpen(true);
  };
  const handleAddSubmit = async e => {
    e.preventDefault();
    try {
      const { data: created } = await axios.post('/cycles', {
        ...schedule,
        parentCourseId: nextFrom ? nextFrom.parentCourseId : parentId,
        previousCycleId: nextFrom?.id || undefined,
        studentIds: nextFrom ? nextFrom.chosen : undefined,
        pendingItems: nextFrom?.pending ? nextFrom.pending.filter(i => nextFrom.chosenPending.includes(i.key)).map(i => ({ ...(i.pendingId ? { pendingId: i.pendingId } : { testId: i.testId }), ...(nextFrom.choices[i.key] || {}) })) : undefined,
        cycleNumber: name,instructorId:newInstructorId||undefined,hourlyRate:newInstructorId?newInstructorRate:undefined,
        branch,
        details,
        startDate: startDate || null,
        endDate: endDate || null,
        totalHours: totalHours || null,
        courseFee: courseFee || 0
      });
      const joined = (nextFrom?.chosen.length || 0) + (nextFrom?.chosenPending?.length || 0);
      toast.success(nextFrom ? `${nextFrom.fromPending ? 'Course' : 'Next level'} created${joined ? ` with ${joined} students` : ''}` : 'Cycle created');
      setIsAddModalOpen(false);
      resetForm();
      showJustAdded([created.id], created.branch);
      fetchData();
    } catch (error) {
      toast.error(error.response?.data?.error || 'Failed to create course');
    }
  };
  const handleEditSubmit = async e => {
    e.preventDefault();
    if (editSaving) return;
    setEditSaving(true);
    try {
      await axios.put(`/cycles/${editingCourse.id}`, {
        isOnline: Boolean(editingCourse.isOnline), venue: editingCourse.venue, classStartTime: editingCourse.classStartTime, classEndTime: editingCourse.classEndTime,
        cycleNumber: editingCourse.cycleNumber,
        branch: editingCourse.branch,
        details: editingCourse.details,
        startDate: editingCourse.startDate || null,
        endDate: editingCourse.endDate || null,
        isFinished: editingCourse.isFinished,
        totalHours: editingCourse.totalHours || null,
        courseFee: editingCourse.courseFee || 0
      });
      toast.success('Cycle updated');
      setEditingCourse(null);
      fetchData();
    } catch (error) {
      toast.error(error.response?.data?.error || 'Update failed');
    } finally { setEditSaving(false); }
  };
  const confirmDelete = async () => {
    try {
      await axios.delete(`/cycles/${deleteId}`);
      toast.success('Cycle archived');
      setDeleteId(null);
      fetchData();
    } catch (error) {
      toast.error(error.response?.data?.error || 'Archive failed');
    }
  };
  const handleAssignSubmit = async e => {
    e.preventDefault();
    try {
      const payload = {
        instructorId: selectedInstructorId || null
      };
      if (payrollAccess) {
        payload.hourlyRate = hourlyRate;
      }
      const res = await axios.post(replacementAssignmentId ? `/cycles/${assignCourseId}/instructors/${replacementAssignmentId}/replace` : `/cycles/${assignCourseId}/instructors`, payload);
      if (res.data.pending) {
        toast.success('Assignment request submitted for approval');
      } else {
        toast.success("Employee assigned");
      }
      setIsAssignModalOpen(false);
      setAssignCourseId(null);
      setSelectedInstructorId('');
      setHourlyRate('');
      fetchData();
    } catch (error) {
      toast.error(error.response?.data?.error || 'Assignment failed');
    }
  };
  const handleRevertFinish = courseId => {
    setConfirmAction({
      title: 'Reopen cycle',
      message: 'Reopen this cycle? The unpaid employee earnings from completing it are removed (hours closed early stay). Student payments are kept. If any of those earnings is already processing or paid, the cycle stays completed.',
      confirmText: 'Reopen',
      confirmColor: "appearance-bg-amber-600 appearance-text-white appearance-hover-bg-amber-700",
      titleColor: "appearance-text-amber-700",
      action: async () => {
        try {
          await axios.post(`/cycles/${courseId}/revert`);
          toast.success('Cycle reopened');
          fetchData();
        } catch (error) {
          toast.error(error.response?.data?.error || 'The cycle could not be reopened.', { duration: 8000 });
        }
      }
    });
  };
  const handleRemoveInstructor = (courseId, courseInstructorId) => {
    const isJunior = !payrollAccess;
    setConfirmAction({
      title: isJunior ? "Request Employee Removal" : "Remove Employee",
      message: isJunior ? "Are you sure you want to request removing this employee? A manager will review your request." : "Are you sure you want to remove this employee from the course?",
      confirmText: isJunior ? 'Submit Request' : 'Remove',
      confirmColor: "appearance-bg-red-600 appearance-text-white appearance-hover-bg-red-700",
      titleColor: "appearance-text-red-700",
      action: async () => {
        try {
          const res = await axios.delete(`/cycles/${courseId}/instructors/${courseInstructorId}`);
          toast.success(res.data?.message || "Employee removed");
          fetchData();
        } catch (error) {
          toast.error(error.response?.data?.error || "Failed to remove employee");
        }
      }
    });
  };
  const confirmMarkFinished = async e => {
    e.preventDefault();
    try {
      const ih = Object.keys(instructorHours).map(id => ({
        courseInstructorId: id,
        hoursTaught: instructorHours[id]
      }));
      await axios.post(`/cycles/${finishingCourse.id}/finish`, {
        totalHours: finishTotalHours,
        instructorHours: ih
      });
      toast.success('Course marked as finished');
      setFinishingCourse(null);
      fetchData();
    } catch (error) {
      toast.error(error.response?.data?.error || 'Failed to finish course');
    }
  };
  const resetForm = () => {
    setNextFrom(null);
    setNewInstructorId('');setNewInstructorRate('');
    setName('');
    setBranch(branchScope || BRANCHES[0]);
    setTotalHours('');
    setCourseFee(''); setSchedule({});
    setDetails('');
    setStartDate('');
    setEndDate('');
  };
  const handleOpenEnroll = course => {setEnrollSession(n=>n+1);setEnrollingCourse(course);};
  const handleOpenEditEnrollment = (course, enrollment) => {
    setEditingEnrollment({
      courseId: course.id,
      courseName: course.name,
      enrollment
    });
    if (enrollment.customFee === 0) {
      setEditFeeType('waive');
      setEditCustomFee('');
    } else if (enrollment.customFee !== null && enrollment.customFee !== undefined) {
      setEditFeeType('custom');
      setEditCustomFee(String(enrollment.customFee));
    } else {
      setEditFeeType('standard');
      setEditCustomFee('');
    }
  };
  const handleEditEnrollmentSubmit = async e => {
    e.preventDefault();
    try {
      let customFeePayload = null;
      if (editFeeType === 'waive') customFeePayload = 0;else if (editFeeType === 'custom') customFeePayload = editCustomFee ? parseFloat(editCustomFee) : null;
      await axios.put(`/cycles/${editingEnrollment.courseId}/enrollments/${editingEnrollment.enrollment.id}`, {
        customFee: customFeePayload
      });
      toast.success('Enrollment payment updated');
      setEditingEnrollment(null);
      fetchData();
    } catch (error) {
      toast.error(error.response?.data?.error || 'Failed to update payment');
    }
  };
  const handleRequestRemoveEnrollment = (course, enrollment) => {
    setRemovalOptions({mode:'KEEP',tuitionReduction:0,bookReduction:0,confirm:false});
    setRemovingEnrollment({
      courseId: course.id,
      courseName: course.name,
      enrollment
    });
  };
  const handleConfirmRemoveEnrollment = async () => {
    if (!removingEnrollment||removalBusy.current) return;
    removalBusy.current=true;setRemovalSaving(true);
    try {
      const {
        courseId,
        enrollment
      } = removingEnrollment;
      await axios.delete(`/cycles/${courseId}/enrollments/${enrollment.id}`, {
        data: {
          ...removalOptions
        }
      });
      toast.success(`Removed ${enrollment.student.name} from course`);
      window.dispatchEvent(new Event('notifications-updated'));
      setRemovingEnrollment(null);
      fetchData();
    } catch (error) {
      toast.error(error.response?.data?.error || error.response?.data?.message || 'Failed to remove student');
    }finally{removalBusy.current=false;setRemovalSaving(false);}
  };
  const isAnyFilterActive = Boolean(filterName || filterBranch || filterOnline || filterStatus);
  const clearAllFilters = () => {
    setFilterName('');
    setFilterBranch('');
    setFilterOnline('');
    setFilterStatus('');
  };

  // Filter logic

  const filteredCourses = courses;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const canSelectCycles = user.role !== 'user';
  const toggleSelectCycle = id => setSelectedCycleIds(ids => ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]);
  const toggleSelectAll = () => setSelectedCycleIds(filteredCourses.length && filteredCourses.every(c => selectedCycleIds.includes(c.id)) ? [] : filteredCourses.map(c => c.id));
  // Picks every matching cycle in the date range, across all pages.
  const selectAllInRange = async () => {
    try {
      const { data } = await axios.get('/cycles', { params: { ...listParams.current, page: undefined, pageSize: undefined, from: dateRangeStart || undefined, to: dateRangeEnd || undefined, idsOnly: 1 } });
      setSelectedCycleIds(data.ids);
      if (!data.ids.length) toast('No cycles start in that range.');
    } catch (error) {
      toast.error(error.response?.data?.error || 'Could not select the cycles in that range.');
    }
  };

  const handleBulkArchive = async () => {
    if (!selectedCycleIds.length) return;
    setBulkActionBusy(true);
    try {
      const res = await axios.post('/cycles/bulk-archive', { ids: selectedCycleIds });
      toast.success(res.data.message || 'Cycles archived successfully');
      setSelectedCycleIds([]);
      fetchData();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to archive cycles');
    } finally {
      setBulkActionBusy(false);
    }
  };

  const handleBulkDeleteDone = message => {
    toast.success(message || 'Selected cycles updated');
    setSelectedCycleIds([]);
    setBulkDeleteModalOpen(false);
    fetchData();
  };
  useEffect(() => {
    if (loading || !location.state) return;
    const {
      search,
      status,
      create,
      openReviewId,
      branch: requestedBranch
    } = location.state;
    if (requestedBranch) setFilterBranch(requestedBranch);
    if (search) setFilterName(search);
    if (status) setFilterStatus(status);
    if (location.state.fromPending && user.role !== 'user') openFromPending(location.state.fromPending);
    if (create && user.role !== 'user') { if (!parentId) { navigate('/courses', { state: { create: true }, replace: true }); return; } openCreate(); }
    if (openReviewId && payrollAccess) {
      const course = courses.find(c => c.pendingAssignments?.some(p => p.id === openReviewId));
      if (course) {
        setReviewingAssignment(course.pendingAssignments.find(p => p.id === openReviewId));
        setExpandedCourse(null);
      } else {
        // The cycle may be on another page: load the request on its own.
        axios.get('/assignments/' + openReviewId).then(({ data }) => setReviewingAssignment(data)).catch(error => toast.error(error.response?.data?.error || 'This request could not be opened.'));
      }
    }
    navigate(location.pathname, {
      replace: true,
      state: null
    });
  }, [loading, location.state, courses, navigate, location.pathname, user.role]);
  if (loading) return <div className="loading-state"><span className="loading-spinner" />Loading cycles…</div>;
  if (loadError) return <section className="panel"><EmptyState title="Courses couldn’t be loaded" description="Check your connection and try again."><button className="btn-primary" onClick={fetchData}>Try again</button></EmptyState></section>;
  // The branches the edited cycle's umbrella is open for (also in "All cycles", where no umbrella is open).
  const editOpen = parentCourse ? umbrellaOpen : String(editingCourse?.parentCourse?.branches || '').split(',');
  const editForm = editingCourse ? (
            <form onSubmit={handleEditSubmit} className="cycle-inline-edit">

              <div>

                <label className="input-label appearance-text-emerald-900">Level</label>

                <input type="number" min="1" step="1" className="input-field appearance-border-gray-200 appearance-focus-border-emerald-500" value={editingCourse.cycleNumber ?? ''} placeholder={allowsNoLevel(editingCourse.parentCourse?.name) ? 'No level' : undefined} onChange={e => setEditingCourse({
                ...editingCourse,
                cycleNumber: e.target.value
              })} required={!allowsNoLevel(editingCourse.parentCourse?.name)} />

              </div>

              <div>

                <label className="input-label appearance-text-emerald-900">Branch</label>

                <CustomFilterDropdown options={branchOptions.filter(o => editOpen.includes(o.value) || o.value === editingCourse.branch)} value={editingCourse.branch} onChange={val => setEditingCourse({
                ...editingCourse,
                branch: val
              })} />

              </div>

              <div>

                <label className="input-label appearance-text-emerald-900">Details / Description</label>

                <textarea className="input-field appearance-border-gray-200 appearance-focus-border-emerald-500 min-h-[80px]" value={editingCourse.details || ''} onChange={e => setEditingCourse({
                ...editingCourse,
                details: e.target.value
              })} />

              </div>

              <div className="flex gap-4">

                <div className="flex-1">

                  <label className="input-label appearance-text-emerald-900">Start Date</label>

                  <DateInput  className="input-field appearance-border-gray-200 appearance-focus-border-emerald-500" value={editingCourse.startDate ? editingCourse.startDate.split('T')[0] : ''} onChange={e => setEditingCourse({
                  ...editingCourse,
                  startDate: e.target.value
                })} />

                </div>

                <div className="flex-1">

                  <label className="input-label appearance-text-emerald-900">End Date</label>

                  <DateInput  className="input-field appearance-border-gray-200 appearance-focus-border-emerald-500" value={editingCourse.endDate ? editingCourse.endDate.split('T')[0] : ''} onChange={e => setEditingCourse({
                  ...editingCourse,
                  endDate: e.target.value
                })} />

                </div>

              </div>

              <CycleScheduleFields value={editingCourse} onChange={setEditingCourse} />
<div className="flex gap-4">

                <div className="flex-1">

                  <label className="input-label appearance-text-emerald-900">Total Cycle Hours</label>

                  <input type="number" step="0.5" className="input-field appearance-border-gray-200 appearance-focus-border-emerald-500" value={editingCourse.totalHours || ''} onChange={e => setEditingCourse({
                  ...editingCourse,
                  totalHours: e.target.value
                })} />

                </div>

                <div className="flex-1">

                  <label className="input-label appearance-text-emerald-900">Tuition Fee (EGP)</label>

                  <input type="number" step="100" min="0" placeholder="e.g. 3500" className="input-field appearance-border-gray-200 appearance-focus-border-emerald-500" value={editingCourse.courseFee || ''} onChange={e => setEditingCourse({
                  ...editingCourse,
                  courseFee: e.target.value
                })} />

                </div>

              </div>

              <div className="flex justify-end gap-3 appearance-mt-4">

                <button type="button" onClick={() => setEditingCourse(null)} className="btn-secondary">Cancel</button>

                <button type="submit" disabled={editSaving} className="btn-primary">{editSaving ? 'Saving…' : 'Save changes'}</button>

              </div>

            </form>
  ) : null;
  // Linked levels (KET 1 -> KET 2 -> ...) arrive next to each other; show each chain as one group.
  // Inside a chain, levels follow their links (KET 1 -> KET 2 -> KET 3), not their start dates.
  const linkOrder = group => {
    if (group.length < 2) return group;
    const ids = new Set(group.map(c => c.id));
    const byStart = (a, b) => String(a.startDate).localeCompare(String(b.startDate));
    const children = new Map();
    for (const c of group) {
      const parent = ids.has(c.previousCycle?.id) ? c.previousCycle.id : null;
      children.set(parent, [...(children.get(parent) || []), c]);
    }
    const ordered = [];
    const walk = parent => (children.get(parent) || []).sort(byStart).forEach(c => { ordered.push(c); walk(c.id); });
    walk(null);
    return ordered.length === group.length ? ordered : group;
  };
  const chainGroups = filteredCourses.reduce((groups, course) => {
    const last = groups[groups.length - 1];
    if (last && course.chainId && last[0].chainId === course.chainId) last.push(course);
    else groups.push([course]);
    return groups;
  }, []).map(linkOrder);
  const chainTitle = group => group.map(c => c.name).join(' → ');
  // Everything a cycle's card, row or details window needs (handlers open the dialogs on this page).
  const cycleProps = course => ({
    course: course,
    justAdded: justAdded.includes(course.id),
    studentQuery: query,
    isSelected: selectedCycleIds.includes(course.id),
    onToggleSelect: canSelectCycles && !course.lockedReason ? () => toggleSelectCycle(course.id) : undefined,
    editForm: editingCourse?.id === course.id ? editForm : null,
    onCancelEdit: () => { if (!editSaving) setEditingCourse(null); },
    expanded: expandedCourse === course.id,
    user: user,
    onPaymentsChanged: fetchData,
    onReplace: assignmentId => {
            setReplacementAssignmentId(assignmentId);
            setAssignCourseId(course.id);
            setSelectedInstructorId('');
            setHourlyRate('');
            setExpandedCourse(null);
            setIsAssignModalOpen(true);
          },
    onRestore: async () => {
            await axios.post(`/cycles/${course.id}/restore`);
            fetchData();
          },
    onExpand: () => { if (editSaving) return; setEditingCourse(null); setExpandedCourse(expandedCourse === course.id ? null : course.id); },
    onAssign: () => {
            setReplacementAssignmentId(null);
            setAssignCourseId(course.id);
            setIsAssignModalOpen(true);
            setSelectedInstructorId('');
            setHourlyRate('');
          },
    // A course of the old Online branch stays online when an admin moves it to a branch.
    onEdit: () => setEditingCourse(String(course.branch).startsWith('ONLINE-OLD') ? { ...course, isOnline: true, venue: '' } : course),
    onPermanentDelete: () => setPermanentTarget(course),
    onDelete: () => setDeleteId(course.id),
    onRevert: () => handleRevertFinish(course.id),
    onRemove: id => handleRemoveInstructor(course.id, id),
    onReview: setReviewingAssignment,
    onFinish: () => {
            setFinishingCourse(course);
            setFinishTotalHours(course.totalHours || '');
            const ih = {};
            startHours(course, ih);
            setInstructorHours(ih);
          },
    onNextLevel: () => handleNextLevel(course),
    onEnroll: () => handleOpenEnroll(course),
    onEditEnrollment: enr => handleOpenEditEnrollment(course, enr),
    onRemoveEnrollment: enr => handleRequestRemoveEnrollment(course, enr)
  });
  const renderTile = course => <CourseTile key={course.id} {...cycleProps(course)} />;
  const renderRow = course => <CourseRows key={course.id} {...cycleProps(course)} />;
  // Inside Group or Private, the top of the page carries that section's colour and name.
  const heroSection = parentCourse ? (parentCourse.isPrivate ? 'private' : 'group') : section || null;
  const sheetAllowed = payrollAccess && heroSection === 'private';
  const shownView = sheetAllowed ? privateView : view === 'sheet' ? 'list' : view;
  const pickView = next => {
    if (sheetAllowed) { setPrivateView(next); try { localStorage.setItem('aast-private-course-view', next); } catch { /* per-browser only */ } }
    else { setView(next); try { localStorage.setItem('aast-course-view', next); } catch { /* per-browser only */ } }
  };
  // A sheet row opens the same cycle window as the list.
  const openSheetCycle = async id => {
    try { const { data } = await axios.get('/cycles/' + id); setEditingCourse(null); setSheetCycle(data); setExpandedCourse(id); }
    catch (error) { toast.error(error.response?.data?.error || 'This cycle could not be opened.'); }
  };
  const heading = <>
      <nav className="course-breadcrumb" aria-label="Breadcrumb"><Link to="/courses">Courses</Link><ChevronRight size={14} />{heroSection && <><Link to={SECTIONS[heroSection].path}>{SECTIONS[heroSection].label}</Link><ChevronRight size={14} /></>}<span>{parentCourse?.name || 'All cycles'}</span></nav>
      <PageHeading eyebrow={parentCourse?.code || (heroSection ? SECTIONS[heroSection].short : 'Across the academy')} title={parentCourse ? `${parentCourse.name} cycles` : heroSection ? `All ${SECTIONS[heroSection].short.toLowerCase()} cycles` : 'All cycles'} description="Every cycle has its own teaching team, students, and financial records.">

        {user.role !== 'user' && <ExcelExportButton parentCourseId={parentId} />}
        {user.role !== 'user' && parentCourse && !parentCourse.archivedAt && <button className="btn-secondary export-format-excel" onClick={() => setImportOpen(true)}><FileSpreadsheet size={16} />Import cycle from Excel</button>}

        {user.role !== 'user' && parentCourse && !parentCourse.archivedAt && <button className="btn-primary" disabled={!createBranchOptions.length} title={createBranchOptions.length ? undefined : branchScope ? 'This umbrella is not open for your branch yet.' : 'Open this umbrella for a branch first.'} onClick={openCreate}><Plus size={16} />New cycle</button>}
      </PageHeading>
    </>;
  return <div className="courses-page cycles-page">

      {heroSection ? <SectionHero section={heroSection}>{heading}</SectionHero> : heading}

      <div className="section-tabs" aria-label="Course status">

        {[['', 'All cycles', counts.all ?? 0, Layers, 'all'], ['active', 'Active', counts.active ?? 0, PlayCircle, 'active'], ['finished', 'Completed', counts.finished ?? 0, CircleCheck, 'done'], ['tuition-due', 'Tuition outstanding', counts.tuitionDue ?? 0, Wallet, 'owed'], ...(payrollAccess ? [['payroll-due', "Employee payments due", counts.payrollDue ?? 0, HandCoins, 'pay']] : []), ['pending', 'Pending approval', counts.pending ?? 0, Hourglass, 'wait'], ...(user.role !== 'user' ? [['archived', 'Archived', counts.archived ?? 0, Archive, 'archived']] : [])].map(([value, label, count, Icon, tone]) => <MotionTab key={value} active={filterStatus === value} onClick={() => setFilterStatus(value)}><Icon size={15} className={'status-tab-icon tone-' + tone} aria-hidden="true" />{label}<span>{count}</span></MotionTab>)}

      </div>

      {filterStatus === 'tuition-due' && <p className="payment-view-note">Courses with remaining student tuition, including partial payments. Retained financial records still count; archived financial records do not.</p>}
      {filterStatus === 'payroll-due' && <p className="payment-view-note">Completed courses with unpaid employee earnings. Employee payments are settled after course completion.</p>}
      <section className={shownView === 'grid' ? 'course-collection' : 'panel course-collection list-view' + (shownView === 'sheet' ? ' sheet-mode' : '')}>

        <div className="filter-toolbar">

          <div className="search-field"><Search size={17} /><input aria-label="Search cycles" placeholder="Search cycles, employees, branches, students or phone…" value={filterName} onChange={e => setFilterName(e.target.value)} /></div>

          <div className="filter-select"><CustomFilterDropdown value={filterBranch} onChange={setFilterBranch} options={branchOptions} placeholder="All branches" /></div>
          <div className="filter-select"><CustomFilterDropdown value={filterOnline} onChange={setFilterOnline} options={[{ value: 'yes', label: 'Online only' }, { value: 'no', label: 'Not online' }]} placeholder="Online or not" /></div>
          <div className="flex items-center gap-2 text-xs text-slate-600 bg-white border border-slate-200 rounded-md px-3 py-2">
            <span>Range:</span>
            <input type="date" aria-label="Start date from" value={dateRangeStart} onChange={e => setDateRangeStart(e.target.value)} className="bg-transparent border-none text-xs" />
            <span>to</span>
            <input type="date" aria-label="Start date to" value={dateRangeEnd} onChange={e => setDateRangeEnd(e.target.value)} className="bg-transparent border-none text-xs" />
            {(dateRangeStart || dateRangeEnd) && <button type="button" className="text-button font-semibold" onClick={selectAllInRange}>Select range</button>}
          </div>

          {isAnyFilterActive && <button className="text-button" onClick={clearAllFilters}><X size={14} />Reset</button>}

          {shownView !== 'sheet' && <span className="result-count">{total} cycles</span>}<div className="view-switch" aria-label="Cycle view">{sheetAllowed && <button aria-label="Sheet view" title="Sheet view: each employee's students, like the Excel sheets" aria-pressed={shownView === 'sheet'} className={shownView === 'sheet' ? 'active' : ''} onClick={() => pickView('sheet')}><Table size={17} /></button>}<button aria-label="Card view" aria-pressed={shownView === 'grid'} className={shownView === 'grid' ? 'active' : ''} onClick={() => pickView('grid')}><LayoutGrid size={17} /></button><button aria-label="List view" aria-pressed={shownView === 'list'} className={shownView === 'list' ? 'active' : ''} onClick={() => pickView('list')}><List size={18} /></button></div>

        </div>

        {canSelectCycles && selectedCycleIds.length > 0 && (
          <div className="flex items-center justify-between p-3 bg-slate-900 text-white rounded-lg mb-4 shadow">
            <span className="font-semibold text-sm">{selectedCycleIds.length} cycles selected</span>
            <div className="flex items-center gap-2">
              <button type="button" className="btn-secondary text-xs" disabled={bulkActionBusy} onClick={handleBulkArchive}>
                <Archive size={14} /> Archive selected
              </button>
              <button type="button" className="btn-secondary bg-red-600 hover:bg-red-700 text-white border-none text-xs" disabled={bulkActionBusy} onClick={() => setBulkDeleteModalOpen(true)}>
                <Trash2 size={14} /> Delete selected
              </button>
              <button type="button" className="text-button text-slate-300 hover:text-white text-xs" onClick={() => setSelectedCycleIds([])}>
                Clear
              </button>
            </div>
          </div>
        )}
        {/* Switching to or from the sheet fades like the other views. */}
        <MotionRegion transitionKey={shownView === 'sheet' ? 'sheet' : 'cycles'}>
        {shownView === 'sheet' ? <SheetView params={{ parentCourseId: parentId || undefined, search: query || undefined, branch: filterBranch || undefined, online: filterOnline || undefined, status: filterStatus || undefined, from: dateRangeStart || undefined, to: dateRangeEnd || undefined }} refreshKey={sheetRefresh} onOpen={openSheetCycle} justAdded={justAdded} focus={sheetFocus} /> : <>
        <MotionRegion transitionKey={shownView + ':' + filterStatus + ':' + filterBranch + ':' + filterOnline}>

        {shownView === 'grid' ? <div className="course-grid">{justAddedExtra.length > 0 && <><div className="just-added-label">Just added · {justAddedExtra.length}</div>{justAddedExtra.map(renderTile)}</>}{chainGroups.map(group => group.length > 1 ? <div className="level-chain" key={'chain-' + group[0].id}><div className="level-chain-label"><Link2 size={14} />{group.length} linked levels · {chainTitle(group)}</div><div className="level-chain-cards">{group.map(renderTile)}</div></div> : renderTile(group[0]))}</div> : <div className="table-scroll"><table className="data-table course-ledger"><thead><tr><th className="select-column">{canSelectCycles && <input type="checkbox" aria-label="Select all" checked={selectedCycleIds.length === filteredCourses.length && filteredCourses.length > 0} onChange={toggleSelectAll} />}</th><th>Course</th><th>Branch</th><th>Teaching team</th><th>Students</th><th>Hours</th><th>Status</th><th aria-label="Details" /></tr></thead>{justAddedExtra.length > 0 && <tbody className="just-added-rows"><tr className="just-added-label-row"><td colSpan={8}>Just added · {justAddedExtra.length}</td></tr>{justAddedExtra.map(renderRow)}</tbody>}{chainGroups.map(group => <tbody key={'rows-' + group[0].id} className={group.length > 1 ? 'level-chain-rows' : undefined}>{group.length > 1 && <tr className="level-chain-head"><td colSpan={8}><Link2 size={13} />{group.length} linked levels · {chainTitle(group)}</td></tr>}{group.map(renderRow)}{group.length > 1 && <tr className="level-chain-gap" aria-hidden="true"><td colSpan={8} /></tr>}</tbody>)}</table></div>}

        {!filteredCourses.length && <div className="empty-state"><BookOpen size={28} /><h3>{isAnyFilterActive ? 'No matching cycles' : 'A fresh start for your courses'}</h3><p>{isAnyFilterActive ? 'Try a different search or reset your filters.' : 'Create the first cycle for this course to get started.'}</p>{isAnyFilterActive && <button className="btn-secondary" onClick={clearAllFilters}>Reset filters</button>}</div>}

        </MotionRegion>

        {pageCount > 1 && <div className="list-pagination">
          <span>Showing {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} of {total}</span>
          <div>
            <button type="button" className="btn-secondary" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>Previous</button>
            <span>Page {page} of {pageCount}</span>
            <button type="button" className="btn-secondary" disabled={page >= pageCount} onClick={() => setPage(p => p + 1)}>Next</button>
          </div>
        </div>}
        <div className="panel-footnote">Showing {filteredCourses.length} of {total} cycles<span>Expand a cycle to manage its details</span></div>
        </>}
        </MotionRegion>
        {sheetCycle && <CycleDetailsModal {...cycleProps(sheetCycle)} expanded={expandedCourse === sheetCycle.id} onExpand={() => { if (editSaving) return; setEditingCourse(null); setExpandedCourse(null); setSheetCycle(null); }} />}

      </section>



      {/* Add Course Modal */}

      <AnimatePresence>{user.role !== 'user' && importOpen && parentCourse && <CycleImportDialog parent={parentCourse} instructors={instructorsList} manager={user.role !== 'user'} onClose={() => setImportOpen(false)} onImported={() => { setFilterName(''); setFilterBranch(''); setFilterOnline(''); setFilterStatus(''); return fetchData(); }} onSaved={async result => { setImportOpen(false); setFilterName(''); setFilterBranch(''); setFilterOnline(''); setFilterStatus(''); addJustAdded([result.cycleId]); await fetchData(); setExpandedCourse(result.cycleId); toast.success(`${result.cycleName} imported`); }} />}</AnimatePresence>
      <AnimatePresence>{isAddModalOpen && <Dialog title="Create cycle" onClose={() => setIsAddModalOpen(false)}>

          <div className="modal-content card max-w-lg w-full relative">

            <h3 className="appearance-text-xl appearance-font-bold appearance-mb-4 appearance-text-emerald-900 flex items-center gap-2">

              <Plus size={20} className="appearance-text-emerald-600" /> {nextFrom ? (nextFrom.fromPending ? 'Create course for waiting students' : 'Create next level') : 'Create Cycle'}

            </h3>

            {nextFrom && (nextFrom.linkOptions ? <label className="next-level-note">Follows<select className="input-field" value={nextFrom.id} onChange={e => setNextFrom(n => ({ ...n, id: e.target.value }))}><option value="">A fresh start, not linked to an earlier level</option>{nextFrom.linkOptions.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label> : <p className="next-level-note">Follows <strong>{nextFrom.name}</strong>. Same umbrella and branch; change anything below before saving.</p>)}
            <form onSubmit={handleAddSubmit} className="flex flex-col gap-4">

              <div>

                <label className="input-label appearance-text-emerald-900">Level</label>

                <input type="number" min="1" step="1" className="input-field appearance-border-gray-200 appearance-focus-border-emerald-500" value={name} onChange={e => setName(e.target.value)} required={!allowsNoLevel(nextFrom ? nextFrom.umbrellaName : parentCourse?.name)} placeholder={allowsNoLevel(nextFrom ? nextFrom.umbrellaName : parentCourse?.name) ? 'Optional for this umbrella' : 'e.g. 1'} /><small className="muted">{namePreview(name, startDate) ? <>This cycle will be named <strong>{namePreview(name, startDate)}</strong>. A second one in the same branch and month gets “(2)”.</> : allowsNoLevel(parentCourse?.name) ? `Leave the level empty for a plain name, e.g. ${parentCourse.name} - November 2026.` : 'The name is the umbrella, the level and the start month, e.g. KET 1 - November 2026.'}</small>

              </div>

              <div>

                <label className="input-label appearance-text-emerald-900">Branch</label>

                {nextFrom ? <div className="input-field next-level-branch">{branch}<small>Linked levels stay in one branch</small></div> : <CustomFilterDropdown options={createBranchOptions} value={branch} onChange={setBranch} allowClear={false} />}

              </div>

              <div>

                <label className="input-label appearance-text-emerald-900">Details / Description</label>

                <textarea className="input-field appearance-border-gray-200 appearance-focus-border-emerald-500 min-h-[80px]" value={details} onChange={e => setDetails(e.target.value)} />

              </div>

              <div className="flex gap-4">

                <div className="flex-1">

                  <label className="input-label appearance-text-emerald-900">Start Date *</label>

                  <DateInput  className="input-field appearance-border-gray-200 appearance-focus-border-emerald-500" value={startDate} onChange={e => setStartDate(e.target.value)} required />

                </div>

                <div className="flex-1">

                  <label className="input-label appearance-text-emerald-900">End Date</label>

                  <DateInput  className="input-field appearance-border-gray-200 appearance-focus-border-emerald-500" value={endDate} onChange={e => setEndDate(e.target.value)} />

                </div>

              </div>

              <CycleScheduleFields value={schedule} onChange={setSchedule} />
              {nextFrom?.pending?.length > 0 && <fieldset className="next-level-students"><legend>Waiting students · {nextFrom.chosenPending.length} of {nextFrom.pending.length}</legend><small className="muted">Ticked because they are waiting for this course. What they paid while waiting moves with them.</small>{nextFrom.pending.map(i => <div key={i.key} className="next-level-waiting"><label className="policy-check"><input type="checkbox" checked={nextFrom.chosenPending.includes(i.key)} onChange={e => setNextFrom(n => ({ ...n, chosenPending: e.target.checked ? [...n.chosenPending, i.key] : n.chosenPending.filter(x => x !== i.key) }))} /><span dir="auto">{i.name}</span><span className="waiting-tag">{i.testId ? 'tested' : 'waiting'}</span></label>{nextFrom.chosenPending.includes(i.key) && courseFee !== '' && <TuitionChoice item={i} fee={courseFee} value={nextFrom.choices[i.key]} onChange={v => setNextFrom(n => ({ ...n, choices: { ...n.choices, [i.key]: v } }))} />}</div>)}{nextFrom.chosenPending.some(k => { const i = nextFrom.pending.find(x => x.key === k); return i && courseFee !== '' && needsChoice(i, courseFee) && !nextFrom.choices[k]?.tuitionType; }) && <small className="alert-error">Choose full, discounted or exempt for each student whose payment differs from the fee.</small>}</fieldset>}
              {nextFrom && nextFrom.students.length > 0 && <fieldset className="next-level-students"><legend>{nextFrom.pending?.length ? 'Others in the course (not waiting)' : 'Students carried over'} · {nextFrom.chosen.length} of {nextFrom.students.length}</legend><small className="muted">They join unpaid at the standard fee; record their payments on the new cycle.</small>{nextFrom.students.length ? nextFrom.students.map(st => <label key={st.id} className="policy-check"><input type="checkbox" checked={nextFrom.chosen.includes(st.id)} onChange={e => setNextFrom(n => ({ ...n, chosen: e.target.checked ? [...n.chosen, st.id] : n.chosen.filter(x => x !== st.id) }))} /><span dir="auto">{st.name}</span></label>) : <small className="muted">No students in the previous level.</small>}</fieldset>}
              {payrollAccess && <><div className="employee-choice-field"><span className="input-label">Employee (optional)</span><EmployeeChoice employees={instructorsList} courseId={nextFrom ? nextFrom.parentCourseId : parentId} courseName={nextFrom ? nextFrom.umbrellaName : parentCourse?.name} value={newInstructorId} onChange={setNewInstructorId}/></div>{newInstructorId&&<label>Hourly rate (EGP) *<input className="input-field" type="number" min="0" step="0.01" required value={newInstructorRate} onChange={e=>setNewInstructorRate(e.target.value)}/><RateSuggestion suggestion={newRateSuggestion} value={newInstructorRate} onUse={setNewInstructorRate}/></label>}</>}
<div className="flex gap-4">

                <div className="flex-1">

                  <label className="input-label appearance-text-emerald-900">Total Cycle Hours</label>

                  <input type="number" step="0.5" className="input-field appearance-border-gray-200 appearance-focus-border-emerald-500" value={totalHours} onChange={e => setTotalHours(e.target.value)} />

                </div>

                <div className="flex-1">

                  <label className="input-label appearance-text-emerald-900">Tuition Fee (EGP)</label>

                  <input type="number" step="100" min="0" placeholder="e.g. 3500" className="input-field appearance-border-gray-200 appearance-focus-border-emerald-500" value={courseFee} onChange={e => setCourseFee(e.target.value)} />

                </div>

              </div>

              <div className="flex justify-end gap-3 appearance-mt-4">

                <button type="button" onClick={() => setIsAddModalOpen(false)} className="btn-secondary">Cancel</button>

                <button type="submit" className="appearance-bg-emerald-600 appearance-hover-bg-emerald-700 appearance-text-white appearance-px-6 appearance-py-2 appearance-rounded-lg appearance-font-bold appearance-transition-colors">Create</button>

              </div>

            </form>

          </div>

        </Dialog>}</AnimatePresence>



      {/* Edit Cycle Modal */}

      <AnimatePresence>{editingCourse && expandedCourse !== editingCourse.id && <Dialog title="Edit cycle" onClose={() => setEditingCourse(null)}>

          <div className="modal-content card max-w-lg w-full relative">

            <h3 className="appearance-text-xl appearance-font-bold appearance-mb-4 appearance-text-emerald-900 flex items-center gap-2">

              <Edit2 size={18} className="appearance-text-emerald-600" /> Edit Cycle

            </h3>

            {editForm}

          </div>

        </Dialog>}</AnimatePresence>



      {/* Assign Instructor Modal */}

      <AnimatePresence>{isAssignModalOpen && <Dialog title={replacementAssignmentId ? "Replace employee" : "Assign employee"} onClose={() => setIsAssignModalOpen(false)}>

          <div className="modal-content card max-w-md w-full relative">

            <h3 className="appearance-text-xl appearance-font-bold appearance-mb-4 appearance-text-emerald-900">{payrollAccess ? (replacementAssignmentId ? "Replace Employee" : "Assign Employee") : replacementAssignmentId ? "Request a replacement" : "Request an employee"}</h3>

            <form onSubmit={handleAssignSubmit} className="flex flex-col gap-4">

              <div>

                <label className="input-label appearance-text-emerald-900">Select Employee</label>

                {(() => {
                  const targetCourse = courses.find(c => c.id === assignCourseId);
                  return <EmployeeChoice employees={instructorsList} courseId={targetCourse?.parentCourseId || parentId} courseName={targetCourse?.parentCourse?.name || parentCourse?.name} value={selectedInstructorId} onChange={setSelectedInstructorId} required exclude={targetCourse?.instructors?.map(ci => ci.instructorId) || []} />;
                })()}

              </div>

              {payrollAccess && <div>

                  <label className="input-label appearance-text-emerald-900">Hourly Rate (EGP)</label>

                  <input type="number" step="0.01" className="input-field appearance-border-gray-200 appearance-focus-border-emerald-500" value={hourlyRate} onChange={e => setHourlyRate(e.target.value)} required placeholder="e.g. 150" />
                  <RateSuggestion suggestion={assignRateSuggestion} value={hourlyRate} onUse={setHourlyRate} />

                </div>}

              <div className="flex justify-end gap-3 appearance-mt-4">

                <button type="button" onClick={() => setIsAssignModalOpen(false)} className="btn-secondary">Cancel</button>

                <button type="submit" className="appearance-bg-emerald-600 appearance-hover-bg-emerald-700 appearance-text-white appearance-px-6 appearance-py-2 appearance-rounded-lg appearance-font-bold appearance-transition-colors">{payrollAccess ? "Assign" : "Send request"}</button>

              </div>

            </form>

          </div>

        </Dialog>}</AnimatePresence>



      {/* Finish Course Modal */}

      <AnimatePresence>{finishingCourse && <Dialog title="Complete cycle" onClose={() => setFinishingCourse(null)}>

          <div className="modal-content card max-w-md w-full relative">

            <h3 className="appearance-text-xl appearance-font-bold appearance-mb-2 appearance-text-emerald-700 flex items-center gap-2">

              <CheckCircle size={20} /> Finish Course

            </h3>

            <form onSubmit={confirmMarkFinished}>

              <div className="appearance-bg-emerald-50 appearance-p-4 appearance-rounded-lg appearance-border appearance-border-emerald-100 appearance-mb-4 flex flex-col gap-4">

                <div>

                  <label className="input-label appearance-text-emerald-900">Total Cycle Hours</label>

                  <input type="number" step="0.5" min="0.5" className="input-field appearance-border-emerald-200 appearance-focus-border-emerald-500" value={finishTotalHours} onChange={e => setFinishTotalHours(e.target.value)} required />

                </div>



              </div>

              

              {finishingCourse.instructors.length > 0 && <div className="appearance-mb-6 appearance-p-4 appearance-border appearance-border-gray-200 appearance-rounded-lg appearance-bg-gray-50">

                  <div className="flex justify-between items-center appearance-mb-3">

                    <h4 className="appearance-font-bold appearance-text-sm appearance-text-emerald-950">Distribute Hours</h4>

                    {finishTotalHours && <span className={`appearance-text-xs appearance-font-semibold appearance-px-2 appearance-py-0-5 appearance-rounded ${Math.abs(Object.values(instructorHours).reduce((a, b) => a + (parseFloat(b) || 0), 0) - parseFloat(finishTotalHours)) < 0.01 ? "appearance-bg-emerald-100 appearance-text-emerald-800" : "appearance-bg-amber-100 appearance-text-amber-800"}`}>

                        Allocated: {Object.values(instructorHours).reduce((a, b) => a + (parseFloat(b) || 0), 0)} / {finishTotalHours} h

                      </span>}

                  </div>

                  {finishingCourse.instructors.map(ci => <div key={ci.id} className="flex justify-between items-center appearance-mb-2">

                      <span className="appearance-text-sm appearance-font-semibold">{ci.instructor.name}{ci.closedAt && <small className="finish-closed-note"> · hours closed</small>}</span>

                      <input type="number" step="0.5" min="0" readOnly={Boolean(ci.closedAt)} title={ci.closedAt ? 'These hours were closed early and stay as they are.' : undefined} className="input-field w-24 appearance-py-1 appearance-border-gray-200 appearance-focus-border-emerald-500" value={instructorHours[ci.id] || ''} onChange={e => ci.closedAt ? null : setInstructorHours({
                  ...instructorHours,
                  [ci.id]: e.target.value
                })} required />

                    </div>)}

                </div>}



              <div className="flex justify-end gap-3">

                <button type="button" onClick={() => setFinishingCourse(null)} className="btn-secondary">Cancel</button>

                <button type="submit" className="appearance-bg-emerald-600 appearance-hover-bg-emerald-700 appearance-text-white appearance-px-4 appearance-py-2 appearance-rounded-lg appearance-font-bold appearance-transition-colors">Confirm Finish</button>

              </div>

            </form>

          </div>

        </Dialog>}</AnimatePresence>



      {/* Delete Confirmation Modal */}

      {permanentTarget && <PermanentDeleteDialog kind="cycle" record={permanentTarget} onClose={() => setPermanentTarget(null)} onDeleted={() => {setPermanentTarget(null);setExpandedCourse(null);fetchData();toast.success("Cycle permanently deleted");}} />}
      <AnimatePresence>{deleteId && <Dialog title="Archive cycle" onClose={() => setDeleteId(null)}>

          <div className="modal-content card max-w-sm w-full relative">

            <h3 className="appearance-text-xl appearance-font-bold appearance-mb-2 appearance-text-red-700">Archive Course</h3>

            <p className="appearance-text-gray-600 appearance-text-sm appearance-mb-4">Archive this course? Its student tuition and employee payroll history will remain available, and a manager can restore the course.</p>

            <div className="flex justify-end gap-3 appearance-mt-4">

              <button onClick={() => setDeleteId(null)} className="btn-secondary">Cancel</button>

              <button onClick={confirmDelete} className="appearance-bg-red-600 appearance-hover-bg-red-700 appearance-text-white appearance-px-4 appearance-py-2 appearance-rounded-lg appearance-font-bold appearance-transition-colors">Archive</button>

            </div>

          </div>

        </Dialog>}</AnimatePresence>



      {/* Custom Action Confirm Modal */}

      <AnimatePresence>{confirmAction && <Dialog title="Confirm action" onClose={() => setConfirmAction(null)}>

          <div className="modal-content card max-w-sm w-full relative appearance-p-6">

            <h3 className={`appearance-text-xl appearance-font-bold appearance-mb-3 ${confirmAction.titleColor}`}>{confirmAction.title}</h3>

            <p className="appearance-text-gray-600 appearance-font-medium appearance-mb-6 appearance-leading-relaxed appearance-text-sm">{confirmAction.message}</p>

            <div className="flex justify-end gap-3 appearance-pt-4 appearance-border-t appearance-border-gray-100">

              <button onClick={() => setConfirmAction(null)} className="btn-secondary appearance-px-5 appearance-py-2">Cancel</button>

              <button onClick={() => {
              confirmAction.action();
              setConfirmAction(null);
            }} className={`appearance-px-5 appearance-py-2 appearance-rounded-lg appearance-font-bold appearance-shadow-sm appearance-transition-colors ${confirmAction.confirmColor}`}>

                {confirmAction.confirmText}

              </button>

            </div>

          </div>

        </Dialog>}</AnimatePresence>



      {/* Review Assignment Request Modal */}

      <AnimatePresence>{reviewingAssignment && <AssignmentReviewDialog key={reviewingAssignment.id} request={{ ...reviewingAssignment, course: courses.find(c => c.id === reviewingAssignment.courseId) || reviewingAssignment.course }} onClose={() => setReviewingAssignment(null)} />}</AnimatePresence>



      <AnimatePresence>{enrollingCourse && <EnrollmentDialog key={enrollSession} course={enrollingCourse} onClose={() => setEnrollingCourse(null)} onSaved={fetchData} />}</AnimatePresence>



      {/* Edit Enrollment / Payment Modal */}

      <AnimatePresence>

        {editingEnrollment && <Dialog title="Edit Enrollment" onClose={() => setEditingEnrollment(null)}>

            <div className="modal-content card max-w-md w-full relative">

              <div className="flex items-center justify-between appearance-mb-4 appearance-pb-2 appearance-border-b appearance-border-gray-100">

                <h3 className="appearance-text-xl appearance-font-bold appearance-text-emerald-900 flex items-center gap-2">

                  <Edit2 size={18} /> Update Tuition Fee

                </h3>

                <button type="button" className="icon-button" onClick={() => setEditingEnrollment(null)}>

                  <X size={18} />

                </button>

              </div>



              <div className="appearance-bg-gray-50 appearance-p-3 appearance-rounded-lg appearance-border appearance-border-gray-200 appearance-mb-4">

                <div className="appearance-text-xs appearance-uppercase appearance-font-bold appearance-text-gray-500 appearance-mb-1">Enrolled Student</div>

                <div className="appearance-font-semibold appearance-text-gray-900">{editingEnrollment.enrollment.student?.name}</div>

                <div className="appearance-text-xs appearance-text-gray-500">Reg: {editingEnrollment.enrollment.student?.registrationNumber} • {editingEnrollment.courseName}</div>

              </div>



              <form onSubmit={handleEditEnrollmentSubmit} className="flex flex-col gap-4">

                <div>

                  <label className="input-label appearance-text-emerald-900">Tuition Fee Rule</label>

                  <CustomFilterDropdown value={editFeeType} onChange={setEditFeeType} allowClear={false} options={[{value:'standard',label:'Standard Course Tuition'},{value:'custom',label:'Adjust / Custom Discounted Fee'},{value:'waive',label:'Remove Fee / 100% Scholarship (0 EGP)'}]} />



                  {editFeeType === 'custom' && <div>

                      <label className="input-label appearance-text-emerald-900">Adjusted Fee (EGP) *</label>

                      <input type="number" min="0" step="50" className="input-field appearance-border-gray-200 appearance-focus-border-emerald-500" placeholder="e.g. 2000" value={editCustomFee} onChange={e => setEditCustomFee(e.target.value)} required />

                    </div>}

                </div>



                <p className="muted">Use Payment history to record collections, refunds, or corrections. Previously recorded payments are preserved.</p>



                <div className="flex justify-end gap-3 appearance-pt-3 appearance-border-t appearance-border-gray-100">

                  <button type="button" className="btn-secondary" onClick={() => setEditingEnrollment(null)}>

                    Cancel

                  </button>

                  <button type="submit" className="btn-primary">

                    Save Changes

                  </button>

                </div>

              </form>

            </div>

          </Dialog>}

      </AnimatePresence>



      <AnimatePresence>{removingEnrollment && <Dialog title="Remove student enrollment" onClose={() => setRemovingEnrollment(null)}><div className="modal-content card enrollment-dialog">

        <h3>Remove {removingEnrollment.enrollment.student?.name} from this course?</h3>

        <p>{removingEnrollment.courseName} · {Number(removingEnrollment.enrollment.amountPaid || 0).toLocaleString()} EGP collected</p>

        <EnrollmentRemovalFields value={removalOptions} onChange={setRemovalOptions} enrollment={removingEnrollment.enrollment}/>

        <div className="payment-entry-actions"><button type="button" className="btn-secondary" onClick={() => setRemovingEnrollment(null)}>Cancel</button><button type="button" className="btn-primary" disabled={removalSaving||!removalOptions.confirm} onClick={handleConfirmRemoveEnrollment}>Permanently remove enrollment</button></div>

      </div></Dialog>}</AnimatePresence>
      <AnimatePresence>{bulkDeleteModalOpen && <BulkDeleteDialog kind="cycle" ids={selectedCycleIds} previewUrl="/cycles/bulk-deletion-preview" deleteUrl="/cycles/bulk-delete" listKey="cycles" onClose={() => setBulkDeleteModalOpen(false)} onDone={handleBulkDeleteDone} />}</AnimatePresence>


    </div>;
};
export default Courses;
