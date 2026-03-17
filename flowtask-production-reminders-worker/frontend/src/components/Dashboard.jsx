
import { useEffect, useMemo, useState } from 'react';
import { io } from 'socket.io-client';
import { api, WS_URL } from '../api';
import { useAuth } from '../context/AuthContext';
import { NotificationCenter } from './NotificationCenter';

const STATUSES = ['TODO', 'IN_PROGRESS', 'DONE'];
const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH'];
const STATUS_LABELS = { TODO: 'К выполнению', IN_PROGRESS: 'В работе', DONE: 'Готово' };
const PRIORITY_LABELS = { LOW: 'Низкий', MEDIUM: 'Средний', HIGH: 'Высокий' };
const ROLE_LABELS = { OWNER: 'Владелец', ADMIN: 'Админ', MEMBER: 'Участник' };

function initialTaskForm() {
  return { title: '', description: '', projectId: '', status: 'TODO', priority: 'MEDIUM', dueDate: '', assigneeId: '' };
}

export function Dashboard() {
  const { user, logout } = useAuth();
  const [projects, setProjects] = useState([]);
  const [tasks, setTasks] = useState([]);
  const [taskForm, setTaskForm] = useState(initialTaskForm());
  const [projectForm, setProjectForm] = useState({ name: '', description: '', color: '#7c3aed' });
  const [inviteForm, setInviteForm] = useState({ email: '', role: 'MEMBER' });
  const [filters, setFilters] = useState({ query: '', status: 'ALL', priority: 'ALL', projectId: 'ALL', view: 'list' });
  const [selectedProjectId, setSelectedProjectId] = useState('ALL');
  const [collaboration, setCollaboration] = useState({ members: [], invites: [], presence: [], audit: [] });
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [theme, setTheme] = useState(() => localStorage.getItem('flowtask_theme') || 'dark');
  const [editingTaskId, setEditingTaskId] = useState(null);
  const [syncStatus, setSyncStatus] = useState('connecting');
  const [lastSyncEvent, setLastSyncEvent] = useState('');
  const [socketRef, setSocketRef] = useState(null);
  const [taskDetails, setTaskDetails] = useState({});
  const [openDetailTaskId, setOpenDetailTaskId] = useState(null);
  const [commentDrafts, setCommentDrafts] = useState({});

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('flowtask_theme', theme);
  }, [theme]);

  async function loadNotifications(silent = true) {
    try {
      const data = await api.getNotifications();
      setNotifications(data.notifications || []);
      setUnreadCount(data.unreadCount || 0);
    } catch (err) {
      if (!silent) setError(err.message);
    }
  }

  async function loadData(silent = false) {
    if (!silent) setLoading(true);
    setError('');
    try {
      const [projectsData, tasksData] = await Promise.all([api.getProjects(), api.getTasks()]);
      setProjects(projectsData.projects);
      setTasks(tasksData.tasks);
      if (selectedProjectId !== 'ALL' && !projectsData.projects.find((project) => project.id === selectedProjectId)) {
        setSelectedProjectId('ALL');
        setFilters((prev) => ({ ...prev, projectId: 'ALL' }));
      }
    } catch (err) {
      setError(err.message);
    } finally {
      if (!silent) setLoading(false);
    }
  }

  async function loadCollaboration(projectId) {
    if (!projectId || projectId === 'ALL') {
      setCollaboration({ members: [], invites: [], presence: [], audit: [] });
      return;
    }
    try {
      const data = await api.getProjectCollaboration(projectId);
      setCollaboration({ members: data.members, invites: data.invites, presence: data.presence, audit: data.audit || [] });
    } catch (err) {
      setError(err.message);
    }
  }

  async function loadTaskDetails(taskId, force = false) {
    if (!force && taskDetails[taskId]) return taskDetails[taskId];
    const data = await api.getTaskDetails(taskId);
    setTaskDetails((prev) => ({ ...prev, [taskId]: data }));
    return data;
  }

  useEffect(() => { Promise.all([loadData(), loadNotifications()]); }, []);

  useEffect(() => {
    const socket = io(WS_URL, { withCredentials: true, transports: ['websocket', 'polling'] });
    setSocketRef(socket);
    socket.on('connect', () => setSyncStatus('connected'));
    socket.on('disconnect', () => setSyncStatus('disconnected'));
    socket.on('connect_error', async () => {
      setSyncStatus('reconnecting');
      try {
        await api.refresh();
        socket.connect();
      } catch {
        setSyncStatus('disconnected');
      }
    });
    socket.on('sync:ready', () => setSyncStatus('connected'));
    socket.on('sync:event', async (event) => {
      setLastSyncEvent(`${event.type} · ${new Date(event.at).toLocaleTimeString('ru-RU')}`);
      await loadData(true);
      if (selectedProjectId !== 'ALL') await loadCollaboration(selectedProjectId);
      if (openDetailTaskId) await loadTaskDetails(openDetailTaskId, true);
      if (event.type.startsWith('notification.') || event.type === 'notification.created') await loadNotifications();
    });
    socket.on('presence:update', (payload) => {
      if (payload.projectId === selectedProjectId) setCollaboration((prev) => ({ ...prev, presence: payload.users }));
    });
    return () => socket.disconnect();
  }, [selectedProjectId, openDetailTaskId]);

  useEffect(() => {
    if (selectedProjectId !== 'ALL') {
      loadCollaboration(selectedProjectId);
      socketRef?.emit('presence:watch', { projectId: selectedProjectId });
    } else {
      socketRef?.emit('presence:watch', { projectId: null });
      setCollaboration({ members: [], invites: [], presence: [], audit: [] });
    }
  }, [selectedProjectId, socketRef]);

  const selectedProject = useMemo(() => projects.find((project) => project.id === selectedProjectId) || null, [projects, selectedProjectId]);
  const currentRole = selectedProject?.accessRole || null;
  const canManageProject = currentRole === 'OWNER' || currentRole === 'ADMIN';

  const filteredTasks = useMemo(() => tasks.filter((task) => {
    const q = filters.query.trim().toLowerCase();
    const matchesQuery = !q || task.title.toLowerCase().includes(q) || (task.description || '').toLowerCase().includes(q);
    const matchesStatus = filters.status === 'ALL' || task.status === filters.status;
    const matchesPriority = filters.priority === 'ALL' || task.priority === filters.priority;
    const targetProjectId = selectedProjectId !== 'ALL' ? selectedProjectId : filters.projectId;
    const matchesProject = targetProjectId === 'ALL' || (task.projectId || '') === targetProjectId;
    return matchesQuery && matchesStatus && matchesPriority && matchesProject;
  }), [tasks, filters, selectedProjectId]);

  const groupedTasks = useMemo(() => STATUSES.reduce((acc, status) => {
    acc[status] = filteredTasks.filter((task) => task.status === status);
    return acc;
  }, {}), [filteredTasks]);

  const availableAssignees = taskForm.projectId ? (taskForm.projectId === selectedProjectId ? collaboration.members.map((member) => member.user) : projects.find((project) => project.id === taskForm.projectId)?.id === selectedProjectId ? collaboration.members.map((member) => member.user) : []) : [user].filter(Boolean);
  const syncLabel = syncStatus === 'connected' ? 'Live-sync активен' : syncStatus === 'reconnecting' ? 'Переподключение...' : 'Оффлайн';

  async function handleCreateProject(e) {
    e.preventDefault();
    setSaving(true); setError(''); setInfo('');
    try {
      const { project } = await api.createProject(projectForm);
      setProjects((prev) => [...prev, project]);
      setProjectForm({ name: '', description: '', color: '#7c3aed' });
      setSelectedProjectId(project.id);
      setFilters((prev) => ({ ...prev, projectId: project.id }));
      setInfo('Проект создан. Теперь можно приглашать участников.');
    } catch (err) { setError(err.message); } finally { setSaving(false); }
  }

  async function handleCreateTask(e) {
    e.preventDefault();
    setSaving(true); setError(''); setInfo('');
    try {
      const payload = { ...taskForm, projectId: taskForm.projectId || null, assigneeId: taskForm.assigneeId || null, dueDate: taskForm.dueDate ? new Date(taskForm.dueDate).toISOString() : null };
      if (editingTaskId) {
        const { task } = await api.updateTask(editingTaskId, payload);
        setTasks((prev) => prev.map((item) => item.id === task.id ? task : item));
        setEditingTaskId(null);
      } else {
        const { task } = await api.createTask(payload);
        setTasks((prev) => [task, ...prev]);
      }
      setTaskForm(initialTaskForm());
      await loadNotifications();
    } catch (err) { setError(err.message); } finally { setSaving(false); }
  }

  function startEditTask(task) {
    setEditingTaskId(task.id);
    setTaskForm({
      title: task.title,
      description: task.description || '',
      projectId: task.projectId || '',
      status: task.status,
      priority: task.priority,
      dueDate: task.dueDate ? new Date(task.dueDate).toISOString().slice(0, 16) : '',
      assigneeId: task.assigneeId || ''
    });
    if (task.projectId) setSelectedProjectId(task.projectId);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function handleDeleteTask(taskId) {
    if (!confirm('Удалить задачу?')) return;
    try {
      await api.deleteTask(taskId);
      setTasks((prev) => prev.filter((task) => task.id !== taskId));
      setTaskDetails((prev) => { const next = { ...prev }; delete next[taskId]; return next; });
    } catch (err) { setError(err.message); }
  }

  async function quickMove(task, status) {
    try {
      const { task: updated } = await api.updateTask(task.id, { status });
      setTasks((prev) => prev.map((item) => item.id === task.id ? updated : item));
      if (openDetailTaskId === task.id) await loadTaskDetails(task.id, true);
    } catch (err) { setError(err.message); }
  }

  async function addSubtask(taskId) {
    const title = prompt('Название подзадачи');
    if (!title) return;
    try {
      const { subtask } = await api.createSubtask(taskId, { title });
      setTasks((prev) => prev.map((task) => task.id === taskId ? { ...task, subtasks: [...task.subtasks, subtask] } : task));
      await loadTaskDetails(taskId, true);
    } catch (err) { setError(err.message); }
  }

  async function toggleSubtask(taskId, subtask) {
    try {
      const { subtask: updated } = await api.updateSubtask(subtask.id, { completed: !subtask.completed });
      setTasks((prev) => prev.map((task) => task.id === taskId ? { ...task, subtasks: task.subtasks.map((item) => item.id === subtask.id ? updated : item) } : task));
      await loadTaskDetails(taskId, true);
    } catch (err) { setError(err.message); }
  }

  async function deleteSubtask(taskId, subtaskId) {
    try {
      await api.deleteSubtask(subtaskId);
      setTasks((prev) => prev.map((task) => task.id === taskId ? { ...task, subtasks: task.subtasks.filter((item) => item.id !== subtaskId) } : task));
      await loadTaskDetails(taskId, true);
    } catch (err) { setError(err.message); }
  }

  async function handleInviteMember(e) {
    e.preventDefault();
    if (!selectedProjectId || selectedProjectId === 'ALL') return;
    setSaving(true); setError(''); setInfo('');
    try {
      const data = await api.inviteProjectMember(selectedProjectId, inviteForm);
      setInfo(data.inviteUrl ? `Приглашение отправлено. Dev-ссылка: ${data.inviteUrl}` : data.message);
      setInviteForm({ email: '', role: 'MEMBER' });
      await loadCollaboration(selectedProjectId);
    } catch (err) { setError(err.message); } finally { setSaving(false); }
  }

  async function changeMemberRole(memberId, role) {
    try {
      await api.updateProjectMember(selectedProjectId, memberId, { role });
      await loadCollaboration(selectedProjectId);
      await loadNotifications();
    } catch (err) { setError(err.message); }
  }

  async function removeMember(memberId) {
    if (!confirm('Удалить участника из проекта?')) return;
    try {
      await api.removeProjectMember(selectedProjectId, memberId);
      await loadCollaboration(selectedProjectId);
      await loadNotifications();
    } catch (err) { setError(err.message); }
  }

  async function toggleTaskDetails(taskId) {
    if (openDetailTaskId === taskId) { setOpenDetailTaskId(null); return; }
    try { await loadTaskDetails(taskId, true); setOpenDetailTaskId(taskId); } catch (err) { setError(err.message); }
  }

  async function addComment(taskId) {
    const body = (commentDrafts[taskId] || '').trim();
    if (!body) return;
    try {
      const data = await api.createComment(taskId, { body });
      setCommentDrafts((prev) => ({ ...prev, [taskId]: '' }));
      if (data.mentions?.length) setInfo(`Упоминания отправлены: ${data.mentions.map((item) => item.name).join(', ')}`);
      await loadTaskDetails(taskId, true);
      await loadNotifications();
    } catch (err) { setError(err.message); }
  }

  async function removeComment(taskId, commentId) {
    try { await api.deleteComment(commentId); await loadTaskDetails(taskId, true); } catch (err) { setError(err.message); }
  }

  async function handleAttachment(taskId, event) {
    const file = event.target.files?.[0];
    if (!file) return;
    try { await api.uploadAttachment(taskId, file); await loadTaskDetails(taskId, true); event.target.value = ''; } catch (err) { setError(err.message); }
  }

  async function removeAttachment(taskId, attachmentId) {
    try { await api.deleteAttachment(attachmentId); await loadTaskDetails(taskId, true); } catch (err) { setError(err.message); }
  }

  async function markNotificationRead(notificationId) {
    try {
      await api.readNotification(notificationId);
      await loadNotifications();
    } catch (err) { setError(err.message); }
  }

  async function markAllNotificationsRead() {
    try {
      await api.readAllNotifications();
      await loadNotifications();
    } catch (err) { setError(err.message); }
  }

  function renderTaskDetails(task) {
    const details = taskDetails[task.id];
    if (openDetailTaskId !== task.id) return null;
    if (!details) return <div className="card-inner">Загрузка деталей...</div>;
    return (
      <div className="task-details-grid">
        <div className="card-inner stack-gap">
          <div className="section-title">Комментарии</div>
          <div className="muted">Поддерживаются @упоминания по имени без пробелов или по email. Пример: @{selectedProject ? 'Иван' : user?.email}</div>
          {details.comments.length === 0 ? <div className="muted">Комментариев пока нет.</div> : details.comments.map((comment) => (
            <div key={comment.id} className="comment-item">
              <div className="comment-head"><strong>{comment.author.name}</strong><span className="muted">{new Date(comment.createdAt).toLocaleString('ru-RU')}</span></div>
              <div>{comment.body}</div>
              {(comment.author.id === user.id || canManageProject) && <button className="chip danger" onClick={() => removeComment(task.id, comment.id)}>Удалить</button>}
            </div>
          ))}
          <textarea rows={3} placeholder="Написать комментарий с @mention" value={commentDrafts[task.id] || ''} onChange={(e) => setCommentDrafts((prev) => ({ ...prev, [task.id]: e.target.value }))} />
          <button className="primary-btn" onClick={() => addComment(task.id)}>Добавить комментарий</button>
        </div>

        <div className="card-inner stack-gap">
          <div className="section-title">Файлы</div>
          <label className="upload-box"><span>Загрузить файл</span><input type="file" onChange={(e) => handleAttachment(task.id, e)} /></label>
          {details.attachments.length === 0 ? <div className="muted">Файлов нет.</div> : details.attachments.map((attachment) => (
            <div key={attachment.id} className="attachment-item">
              <div><a href={`${WS_URL}${attachment.url}`} target="_blank" rel="noreferrer">{attachment.originalName}</a><div className="muted">{Math.round(attachment.size / 1024)} KB · {attachment.uploadedBy?.name || 'Пользователь'}</div></div>
              <button className="chip danger" onClick={() => removeAttachment(task.id, attachment.id)}>Удалить</button>
            </div>
          ))}
        </div>

        <div className="card-inner stack-gap task-activity">
          <div className="section-title">Activity feed</div>
          {details.activity.length === 0 ? <div className="muted">Событий пока нет.</div> : details.activity.map((item) => (
            <div key={item.id} className="activity-item"><strong>{item.actor?.name || 'Система'}</strong><div>{item.message}</div><div className="muted">{new Date(item.createdAt).toLocaleString('ru-RU')}</div></div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <aside className="sidebar card">
        <div>
          <div className="brand">FlowTask</div>
          <div className="muted">{user?.name}<br />{user?.email}</div>
          <div className={`badge ${syncStatus === 'connected' ? 'status-done' : 'status-todo'}`}>{syncLabel}</div>
          {lastSyncEvent && <div className="muted sync-hint">Последнее событие: {lastSyncEvent}</div>}
        </div>
        <div className="sidebar-section">
          <NotificationCenter
            notifications={notifications}
            unreadCount={unreadCount}
            onRefresh={loadNotifications}
            onMarkRead={markNotificationRead}
            onMarkAllRead={markAllNotificationsRead}
            setError={setError}
            setInfo={setInfo}
            selectedProjectId={selectedProjectId}
          />
        </div>
        <div className="sidebar-section">
          <div className="section-title">Тема</div>
          <div className="toggle-row"><button className={theme === 'dark' ? 'chip active' : 'chip'} onClick={() => setTheme('dark')}>Тёмная</button><button className={theme === 'light' ? 'chip active' : 'chip'} onClick={() => setTheme('light')}>Светлая</button></div>
        </div>
        <div className="sidebar-section">
          <div className="section-title">Рабочие пространства</div>
          <div className="project-list compact">
            <button className={selectedProjectId === 'ALL' ? 'chip active' : 'chip'} onClick={() => setSelectedProjectId('ALL')}>Все проекты</button>
            {projects.map((project) => <button key={project.id} className={selectedProjectId === project.id ? 'chip active project-chip' : 'chip project-chip'} onClick={() => setSelectedProjectId(project.id)}><span><span className="project-dot" style={{ background: project.color || '#7c3aed' }} />{project.name}</span><span className="muted">{ROLE_LABELS[project.accessRole] || ''}</span></button>)}
          </div>
        </div>
        <button className="ghost-btn danger" onClick={logout}>Выйти</button>
      </aside>

      <main className="main-content">
        <header className="topbar card">
          <div>
            <h1>{selectedProject ? selectedProject.name : 'Мои задачи и совместные проекты'}</h1>
            <p className="muted">Теперь FlowTask умеет deadline reminders, digest worker и snooze/mute уведомлений по проектам.</p>
          </div>
          <div className="toggle-row"><button className={filters.view === 'list' ? 'chip active' : 'chip'} onClick={() => setFilters((p) => ({ ...p, view: 'list' }))}>Список</button><button className={filters.view === 'board' ? 'chip active' : 'chip'} onClick={() => setFilters((p) => ({ ...p, view: 'board' }))}>Канбан</button><button className="chip" onClick={() => { loadData(); loadNotifications(); }}>Обновить</button></div>
        </header>

        {error && <div className="error-box">{error}</div>}
        {info && <div className="info-box">{info}</div>}

        <section className="forms-grid">
          <form className="card stack-gap" onSubmit={handleCreateTask}>
            <div className="section-title">{editingTaskId ? 'Редактировать задачу' : 'Новая задача'}</div>
            <input placeholder="Название задачи" value={taskForm.title} onChange={(e) => setTaskForm({ ...taskForm, title: e.target.value })} required />
            <textarea placeholder="Описание" value={taskForm.description} onChange={(e) => setTaskForm({ ...taskForm, description: e.target.value })} rows={4} />
            <div className="grid-two">
              <select value={taskForm.projectId} onChange={(e) => setTaskForm({ ...taskForm, projectId: e.target.value, assigneeId: '' })}><option value="">Личная задача</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select>
              <select value={taskForm.assigneeId} onChange={(e) => setTaskForm({ ...taskForm, assigneeId: e.target.value })}><option value="">{taskForm.projectId ? 'Без исполнителя' : 'Я'}</option>{availableAssignees.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}</select>
              <select value={taskForm.status} onChange={(e) => setTaskForm({ ...taskForm, status: e.target.value })}>{STATUSES.map((status) => <option key={status} value={status}>{STATUS_LABELS[status]}</option>)}</select>
              <select value={taskForm.priority} onChange={(e) => setTaskForm({ ...taskForm, priority: e.target.value })}>{PRIORITIES.map((priority) => <option key={priority} value={priority}>{PRIORITY_LABELS[priority]}</option>)}</select>
              <input type="datetime-local" value={taskForm.dueDate} onChange={(e) => setTaskForm({ ...taskForm, dueDate: e.target.value })} />
            </div>
            <div className="toggle-row"><button className="primary-btn" disabled={saving}>{editingTaskId ? 'Сохранить' : 'Создать задачу'}</button>{editingTaskId && <button type="button" className="ghost-btn" onClick={() => { setEditingTaskId(null); setTaskForm(initialTaskForm()); }}>Отмена</button>}</div>
          </form>

          <form className="card stack-gap" onSubmit={handleCreateProject}>
            <div className="section-title">Новый проект</div>
            <input placeholder="Название проекта" value={projectForm.name} onChange={(e) => setProjectForm({ ...projectForm, name: e.target.value })} required />
            <textarea placeholder="Описание" value={projectForm.description} onChange={(e) => setProjectForm({ ...projectForm, description: e.target.value })} rows={4} />
            <input type="color" value={projectForm.color} onChange={(e) => setProjectForm({ ...projectForm, color: e.target.value })} />
            <button className="primary-btn" disabled={saving}>Создать проект</button>
          </form>
        </section>

        {selectedProject && (
          <section className="card collab-grid">
            <div>
              <div className="section-title">Команда проекта</div>
              <div className="presence-list">{collaboration.presence.length === 0 ? <span className="muted">Сейчас никто не смотрит проект.</span> : collaboration.presence.map((person) => <span key={person.userId} className="badge presence-badge">● {person.name}</span>)}</div>
              <div className="member-list">{collaboration.members.map((member) => <div key={member.id} className="card-inner member-row"><div><strong>{member.user.name}</strong><div className="muted">{member.user.email}</div></div><div className="toggle-row compact-row"><span className="badge">{ROLE_LABELS[member.role]}</span>{canManageProject && member.role !== 'OWNER' && <><button className="chip" onClick={() => changeMemberRole(member.id, member.role === 'ADMIN' ? 'MEMBER' : 'ADMIN')}>{member.role === 'ADMIN' ? 'Сделать участником' : 'Сделать админом'}</button><button className="chip danger" onClick={() => removeMember(member.id)}>Удалить</button></>}</div></div>)}</div>
            </div>
            <div>
              <div className="section-title">Приглашения</div>
              {canManageProject ? <form className="stack-gap" onSubmit={handleInviteMember}><input type="email" placeholder="Email участника" value={inviteForm.email} onChange={(e) => setInviteForm({ ...inviteForm, email: e.target.value })} required /><select value={inviteForm.role} onChange={(e) => setInviteForm({ ...inviteForm, role: e.target.value })}><option value="MEMBER">Участник</option><option value="ADMIN">Админ</option></select><button className="primary-btn" disabled={saving}>Отправить приглашение</button></form> : <div className="muted">У вас нет прав на управление участниками.</div>}
              <div className="stack-gap invite-list">{collaboration.invites.length === 0 ? <div className="muted">Активных приглашений нет.</div> : collaboration.invites.map((invite) => <div key={invite.id} className="card-inner"><strong>{invite.email}</strong><div className="muted">Роль: {ROLE_LABELS[invite.role]} · до {new Date(invite.expiresAt).toLocaleDateString('ru-RU')}</div></div>)}</div>
            </div>
          </section>
        )}

        {selectedProject && (
          <section className="card stack-gap">
            <div className="section-title">Audit log проекта</div>
            <div className="audit-list">
              {collaboration.audit.length === 0 ? <div className="muted">Событий пока нет.</div> : collaboration.audit.map((item) => <div key={item.id} className="card-inner activity-item"><strong>{item.actor?.name || 'Система'}</strong><div>{item.message}</div><div className="muted">{new Date(item.createdAt).toLocaleString('ru-RU')}</div></div>)}
            </div>
          </section>
        )}

        <section className="card filters-row">
          <input placeholder="Поиск по задачам" value={filters.query} onChange={(e) => setFilters((p) => ({ ...p, query: e.target.value }))} />
          <select value={filters.status} onChange={(e) => setFilters((p) => ({ ...p, status: e.target.value }))}><option value="ALL">Все статусы</option>{STATUSES.map((status) => <option key={status} value={status}>{STATUS_LABELS[status]}</option>)}</select>
          <select value={filters.priority} onChange={(e) => setFilters((p) => ({ ...p, priority: e.target.value }))}><option value="ALL">Все приоритеты</option>{PRIORITIES.map((priority) => <option key={priority} value={priority}>{PRIORITY_LABELS[priority]}</option>)}</select>
          <select value={filters.projectId} onChange={(e) => setFilters((p) => ({ ...p, projectId: e.target.value }))}><option value="ALL">Все проекты</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select>
        </section>

        {loading ? <div className="card">Загрузка...</div> : filters.view === 'list' ? (
          <section className="task-list">
            {filteredTasks.length === 0 ? <div className="card empty-state">Пока нет задач по выбранным фильтрам.</div> : filteredTasks.map((task) => (
              <article key={task.id} className="card task-card">
                <div className="task-header"><div><h3>{task.title}</h3><div className="task-meta"><span className={`badge status-${task.status.toLowerCase()}`}>{STATUS_LABELS[task.status]}</span><span className={`badge priority-${task.priority.toLowerCase()}`}>{PRIORITY_LABELS[task.priority]}</span>{task.project && <span className="badge project-badge"><span className="project-dot" style={{ background: task.project.color || '#7c3aed' }} />{task.project.name}</span>}{task.assignee && <span className="badge">👤 {task.assignee.name}</span>}</div></div><div className="toggle-row"><button className="chip" onClick={() => toggleTaskDetails(task.id)}>{openDetailTaskId === task.id ? 'Скрыть детали' : 'Детали'}</button><button className="chip" onClick={() => startEditTask(task)}>Редактировать</button><button className="chip danger" onClick={() => handleDeleteTask(task.id)}>Удалить</button></div></div>
                {task.description && <p>{task.description}</p>}
                {task.dueDate && <div className="muted">Дедлайн: {new Date(task.dueDate).toLocaleString('ru-RU')}</div>}
                <div className="subtask-block"><div className="section-title">Подзадачи</div>{task.subtasks.length === 0 ? <div className="muted">Нет подзадач</div> : task.subtasks.map((subtask) => <div key={subtask.id} className="subtask-row"><label><input type="checkbox" checked={subtask.completed} onChange={() => toggleSubtask(task.id, subtask)} /><span className={subtask.completed ? 'done-text' : ''}>{subtask.title}</span></label><button className="chip danger" onClick={() => deleteSubtask(task.id, subtask.id)}>✕</button></div>)}<button className="ghost-btn" onClick={() => addSubtask(task.id)}>+ Добавить подзадачу</button></div>
                <div className="toggle-row">{STATUSES.filter((status) => status !== task.status).map((status) => <button key={status} className="chip" onClick={() => quickMove(task, status)}>{STATUS_LABELS[status]}</button>)}</div>
                {renderTaskDetails(task)}
              </article>
            ))}
          </section>
        ) : (
          <section className="board-grid">{STATUSES.map((status) => <div key={status} className="board-column card"><div className="section-title">{STATUS_LABELS[status]}</div><div className="column-stack">{groupedTasks[status].map((task) => <div key={task.id} className="mini-task card-inner"><strong>{task.title}</strong><div className="task-meta compact-row"><span className={`badge priority-${task.priority.toLowerCase()}`}>{PRIORITY_LABELS[task.priority]}</span>{task.project && <span className="badge project-badge"><span className="project-dot" style={{ background: task.project.color || '#7c3aed' }} />{task.project.name}</span>}{task.assignee && <span className="badge">👤 {task.assignee.name}</span>}</div><div className="toggle-row compact-row wrap-row">{STATUSES.filter((next) => next !== task.status).map((next) => <button key={next} className="chip" onClick={() => quickMove(task, next)}>{STATUS_LABELS[next]}</button>)}</div></div>)}</div></div>)}</section>
        )}
      </main>
    </div>
  );
}
