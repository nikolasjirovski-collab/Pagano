import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { subscribeBrowserPush, unsubscribeBrowserPush } from '../push';

const CHANNELS = [
  { key: 'inApp', label: 'В приложении' },
  { key: 'email', label: 'Email' },
  { key: 'push', label: 'Web Push' }
];

const CATEGORY_LABELS = {
  assignments: 'Назначения',
  mentions: 'Упоминания',
  comments: 'Комментарии',
  roleChanges: 'Роли и доступ',
  projectInvites: 'Приглашения',
  system: 'Системные'
};

const CATEGORY_TYPE_MATCHERS = {
  assignments: ['task_assigned'],
  mentions: ['mention'],
  comments: ['task_comment'],
  roleChanges: ['project_role_changed', 'project_member_removed'],
  projectInvites: ['project_invite'],
  system: ['project_member_joined', 'deadline_reminder', 'daily_digest', 'weekly_digest']
};

function channelField(category, channel) {
  const suffix = channel.charAt(0).toUpperCase() + channel.slice(1);
  return `${category}${suffix}`;
}

export function NotificationCenter({ notifications, unreadCount, onRefresh, onMarkRead, onMarkAllRead, setError, setInfo, selectedProjectId = 'ALL' }) {
  const [settings, setSettings] = useState(null);
  const [categories, setCategories] = useState(CATEGORY_LABELS);
  const [push, setPush] = useState({ configured: false, publicKey: null, subscriptionsCount: 0 });
  const [filter, setFilter] = useState('ALL');
  const [savingField, setSavingField] = useState('');
  const [permissionState, setPermissionState] = useState(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);
  const [projectSetting, setProjectSetting] = useState(null);
  const [projectInfo, setProjectInfo] = useState(null);

  const filteredNotifications = useMemo(() => {
    if (filter === 'ALL') return notifications;
    return notifications.filter((item) => item.meta?.category === filter || CATEGORY_TYPE_MATCHERS[filter]?.includes(item.type));
  }, [filter, notifications]);

  useEffect(() => { loadSettings(); }, []);
  useEffect(() => {
    if (!selectedProjectId || selectedProjectId === 'ALL') {
      setProjectSetting(null);
      setProjectInfo(null);
      return;
    }
    loadProjectSettings(selectedProjectId);
  }, [selectedProjectId]);

  async function loadSettings() {
    try {
      const data = await api.getNotificationSettings();
      setSettings(data.settings);
      setCategories(data.categories || CATEGORY_LABELS);
      setPush(data.push || { configured: false, publicKey: null, subscriptionsCount: 0 });
    } catch (error) {
      setError?.(error.message);
    }
  }

  async function loadProjectSettings(projectId) {
    try {
      const data = await api.getProjectNotificationSettings(projectId);
      setProjectSetting(data.setting || { muteAll: false, muteComments: false, muteAssignments: false, muteMentions: false, muteRoleChanges: false, mutedUntil: null, snoozeLabel: null });
      setProjectInfo(data.project || null);
    } catch (error) {
      setError?.(error.message);
    }
  }

  async function patchSettings(patch) {
    const field = Object.keys(patch)[0] || 'settings';
    setSavingField(field);
    try {
      const data = await api.updateNotificationSettings(patch);
      setSettings(data.settings);
      if ('pushEnabled' in patch && patch.pushEnabled === false) {
        const subscription = await unsubscribeBrowserPush();
        if (subscription?.endpoint) await api.unsubscribePush({ endpoint: subscription.endpoint });
        setPermissionState(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);
      }
      setInfo?.('Настройки уведомлений обновлены');
      await onRefresh?.();
    } catch (error) {
      setError?.(error.message);
    } finally {
      setSavingField('');
    }
  }

  async function patchProjectSetting(patch) {
    if (!selectedProjectId || selectedProjectId === 'ALL') return;
    const field = Object.keys(patch)[0] || 'project';
    setSavingField(`project:${field}`);
    try {
      const data = await api.updateProjectNotificationSettings(selectedProjectId, patch);
      setProjectSetting(data.setting);
      setInfo?.('Настройки уведомлений проекта обновлены');
      await onRefresh?.();
    } catch (error) {
      setError?.(error.message);
    } finally {
      setSavingField('');
    }
  }

  async function enablePush() {
    try {
      if (!push.configured || !push.publicKey) throw new Error('VAPID не настроен на сервере');
      const permission = await Notification.requestPermission();
      setPermissionState(permission);
      if (permission !== 'granted') throw new Error('Браузер не разрешил push-уведомления');
      const subscription = await subscribeBrowserPush(push.publicKey);
      await api.subscribePush(subscription);
      const updated = await api.updateNotificationSettings({ pushEnabled: true });
      setSettings(updated.settings);
      setInfo?.('Web Push включён для этого браузера');
      await loadSettings();
    } catch (error) {
      setError?.(error.message);
    }
  }

  async function disablePush() {
    try {
      const subscription = await unsubscribeBrowserPush();
      if (subscription?.endpoint) await api.unsubscribePush({ endpoint: subscription.endpoint });
      const updated = await api.updateNotificationSettings({ pushEnabled: false });
      setSettings(updated.settings);
      await loadSettings();
      setInfo?.('Web Push отключён');
    } catch (error) {
      setError?.(error.message);
    }
  }

  async function sendTestPush() {
    try {
      const data = await api.sendTestPush();
      setInfo?.(data.message);
    } catch (error) {
      setError?.(error.message);
    }
  }

  async function runWorkerNow() {
    try {
      const data = await api.runNotificationWorker();
      setInfo?.(`Worker выполнен: reminders ${data.result.deadline.sent}, daily ${data.result.digest.daily}, weekly ${data.result.digest.weekly}`);
      await onRefresh?.();
    } catch (error) {
      setError?.(error.message);
    }
  }

  const snooze = async (hours, label) => {
    const until = new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
    await patchProjectSetting({ mutedUntil: until, snoozeLabel: label });
  };

  if (!settings) return <div className="card-inner">Загрузка notification center...</div>;

  return (
    <div className="notification-center stack-gap">
      <div className="card-inner stack-gap">
        <div className="section-title">Notification Center</div>
        <div className="muted">Единый центр для входящих событий, типов уведомлений, digest и deadline reminders.</div>
        <div className="toggle-row wrap-row">
          <span className="badge">Непрочитано: {unreadCount}</span>
          <span className="badge">Push: {push.subscriptionsCount || 0}</span>
          <span className={`badge ${permissionState === 'granted' ? 'status-done' : 'status-todo'}`}>Permission: {permissionState}</span>
        </div>
        <div className="notification-master-grid">
          <label className="switch-row"><input type="checkbox" checked={settings.inAppEnabled} onChange={(e) => patchSettings({ inAppEnabled: e.target.checked })} disabled={savingField === 'inAppEnabled'} /> <span>Включить уведомления в приложении</span></label>
          <label className="switch-row"><input type="checkbox" checked={settings.emailEnabled} onChange={(e) => patchSettings({ emailEnabled: e.target.checked })} disabled={savingField === 'emailEnabled'} /> <span>Включить email-уведомления</span></label>
          <label className="switch-row"><input type="checkbox" checked={settings.pushEnabled} onChange={(e) => e.target.checked ? enablePush() : disablePush()} disabled={!push.configured} /> <span>Включить Web Push для браузера</span></label>
        </div>
        <div className="preference-grid" style={{gridTemplateColumns:'2fr 1fr'}}>
          <div className="preference-label">Deadline reminders</div>
          <label className="switch-row"><input type="checkbox" checked={settings.deadlineRemindersEnabled} onChange={(e) => patchSettings({ deadlineRemindersEnabled: e.target.checked })} /> <span>Включить</span></label>
          <div className="preference-label">За сколько минут напоминать</div>
          <input className="input" type="number" min="5" max="1440" value={settings.reminderLeadMinutes} onChange={(e) => patchSettings({ reminderLeadMinutes: Number(e.target.value) || 60 })} />
          <div className="preference-label">Daily digest</div>
          <label className="switch-row"><input type="checkbox" checked={settings.dailySummaryEnabled} onChange={(e) => patchSettings({ dailySummaryEnabled: e.target.checked })} /> <span>Каждый день</span></label>
          <div className="preference-label">Weekly digest</div>
          <label className="switch-row"><input type="checkbox" checked={settings.weeklyDigestEnabled} onChange={(e) => patchSettings({ weeklyDigestEnabled: e.target.checked })} /> <span>Каждый понедельник</span></label>
          <div className="preference-label">Час отправки digest</div>
          <input className="input" type="number" min="0" max="23" value={settings.digestHour} onChange={(e) => patchSettings({ digestHour: Number(e.target.value) || 9 })} />
        </div>
        <div className="toggle-row wrap-row">
          <button className="ghost-btn" onClick={onMarkAllRead}>Прочитать всё</button>
          <button className="ghost-btn" onClick={onRefresh}>Обновить центр</button>
          <button className="ghost-btn" onClick={sendTestPush} disabled={!settings.pushEnabled || !push.configured}>Тест push</button>
          <button className="ghost-btn" onClick={runWorkerNow}>Запустить worker сейчас</button>
        </div>
        {!push.configured && <div className="muted">Серверный VAPID пока не настроен. Push-канал недоступен.</div>}
      </div>

      {projectInfo && (
        <div className="card-inner stack-gap">
          <div className="section-title">Snooze / mute для проекта {projectInfo.name}</div>
          <div className="toggle-row wrap-row">
            <button className="chip" onClick={() => snooze(1, '1 hour')} disabled={savingField.startsWith('project:')}>На 1 час</button>
            <button className="chip" onClick={() => snooze(8, '8 hours')} disabled={savingField.startsWith('project:')}>На 8 часов</button>
            <button className="chip" onClick={() => snooze(24, '1 day')} disabled={savingField.startsWith('project:')}>На 1 день</button>
            <button className="chip" onClick={() => patchProjectSetting({ mutedUntil: null, snoozeLabel: null, muteAll: false })} disabled={savingField.startsWith('project:')}>Снять snooze</button>
          </div>
          <div className="muted">{projectSetting?.mutedUntil ? `Отключено до ${new Date(projectSetting.mutedUntil).toLocaleString('ru-RU')}` : 'В проекте уведомления активны.'}</div>
          <div className="notification-master-grid">
            <label className="switch-row"><input type="checkbox" checked={Boolean(projectSetting?.muteAll)} onChange={(e) => patchProjectSetting({ muteAll: e.target.checked })} /> <span>Заглушить всё в проекте</span></label>
            <label className="switch-row"><input type="checkbox" checked={Boolean(projectSetting?.muteAssignments)} onChange={(e) => patchProjectSetting({ muteAssignments: e.target.checked })} /> <span>Без назначений</span></label>
            <label className="switch-row"><input type="checkbox" checked={Boolean(projectSetting?.muteComments)} onChange={(e) => patchProjectSetting({ muteComments: e.target.checked })} /> <span>Без комментариев</span></label>
            <label className="switch-row"><input type="checkbox" checked={Boolean(projectSetting?.muteMentions)} onChange={(e) => patchProjectSetting({ muteMentions: e.target.checked })} /> <span>Без упоминаний</span></label>
            <label className="switch-row"><input type="checkbox" checked={Boolean(projectSetting?.muteRoleChanges)} onChange={(e) => patchProjectSetting({ muteRoleChanges: e.target.checked })} /> <span>Без изменений ролей</span></label>
          </div>
        </div>
      )}

      <div className="card-inner stack-gap">
        <div className="section-title">Типы уведомлений</div>
        <div className="preference-grid">
          <div className="preference-head muted">Тип</div>
          {CHANNELS.map((channel) => <div key={channel.key} className="preference-head muted">{channel.label}</div>)}
          {Object.entries(categories).map(([category, label]) => (
            <div key={category} className="preference-row">
              <div key={`${category}-label`} className="preference-label">{label}</div>
              {CHANNELS.map((channel) => {
                const field = channelField(category, channel.key);
                return (
                  <label key={field} className="preference-toggle">
                    <input type="checkbox" checked={Boolean(settings[field])} onChange={(e) => patchSettings({ [field]: e.target.checked })} disabled={savingField === field || (channel.key === 'push' && !settings.pushEnabled)} />
                  </label>
                );
              })}
            </div>
          ))}
        </div>
      </div>

      <div className="card-inner stack-gap">
        <div className="section-title">Входящие события</div>
        <div className="toggle-row wrap-row">
          <button className={filter === 'ALL' ? 'chip active' : 'chip'} onClick={() => setFilter('ALL')}>Все</button>
          {Object.entries(categories).map(([key, label]) => (
            <button key={key} className={filter === key ? 'chip active' : 'chip'} onClick={() => setFilter(key)}>{label}</button>
          ))}
        </div>
        <div className="notification-list">
          {filteredNotifications.length === 0 ? <div className="muted">Событий по выбранному фильтру нет.</div> : filteredNotifications.map((notification) => (
            <div key={notification.id} className={`card-inner notification-item ${notification.readAt ? '' : 'notification-unread'}`}>
              <strong>{notification.title}</strong>
              <div>{notification.body}</div>
              <div className="muted">Тип: {notification.type} · {new Date(notification.createdAt).toLocaleString('ru-RU')}</div>
              {!notification.readAt && <button className="chip" onClick={() => onMarkRead(notification.id)}>Отметить прочитанным</button>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
