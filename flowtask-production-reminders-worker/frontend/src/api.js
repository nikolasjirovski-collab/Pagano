export const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000/api';
export const WS_URL = import.meta.env.VITE_WS_URL || 'http://localhost:4000';

async function request(path, options = {}) {
  const headers = options.body instanceof FormData
    ? { ...(options.headers || {}) }
    : { 'Content-Type': 'application/json', ...(options.headers || {}) };

  const response = await fetch(`${API_URL}${path}`, {
    credentials: 'include',
    headers,
    ...options
  });

  const isJson = response.headers.get('content-type')?.includes('application/json');
  const data = isJson ? await response.json() : null;

  if (!response.ok) {
    const error = new Error(data?.message || 'Request failed');
    if (data?.code) error.code = data.code;
    throw error;
  }

  return data;
}

export const api = {
  register: (payload) => request('/auth/register', { method: 'POST', body: JSON.stringify(payload) }),
  login: (payload) => request('/auth/login', { method: 'POST', body: JSON.stringify(payload) }),
  me: () => request('/auth/me'),
  refresh: () => request('/auth/refresh', { method: 'POST' }),
  logout: () => request('/auth/logout', { method: 'POST' }),
  verifyEmail: (payload) => request('/auth/verify-email', { method: 'POST', body: JSON.stringify(payload) }),
  resendVerification: (payload) => request('/auth/resend-verification', { method: 'POST', body: JSON.stringify(payload) }),
  forgotPassword: (payload) => request('/auth/forgot-password', { method: 'POST', body: JSON.stringify(payload) }),
  resetPassword: (payload) => request('/auth/reset-password', { method: 'POST', body: JSON.stringify(payload) }),

  getProjects: () => request('/projects'),
  createProject: (payload) => request('/projects', { method: 'POST', body: JSON.stringify(payload) }),
  getProjectCollaboration: (projectId) => request(`/projects/${projectId}/collaboration`),
  inviteProjectMember: (projectId, payload) => request(`/projects/${projectId}/invitations`, { method: 'POST', body: JSON.stringify(payload) }),
  acceptProjectInvite: (payload) => request('/projects/invitations/accept', { method: 'POST', body: JSON.stringify(payload) }),
  updateProjectMember: (projectId, memberId, payload) => request(`/projects/${projectId}/members/${memberId}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  removeProjectMember: (projectId, memberId) => request(`/projects/${projectId}/members/${memberId}`, { method: 'DELETE' }),
  updateProject: (id, payload) => request(`/projects/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteProject: (id) => request(`/projects/${id}`, { method: 'DELETE' }),

  getTasks: () => request('/tasks'),
  getTaskDetails: (id) => request(`/tasks/${id}/details`),
  createTask: (payload) => request('/tasks', { method: 'POST', body: JSON.stringify(payload) }),
  updateTask: (id, payload) => request(`/tasks/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteTask: (id) => request(`/tasks/${id}`, { method: 'DELETE' }),

  createSubtask: (taskId, payload) => request(`/tasks/${taskId}/subtasks`, { method: 'POST', body: JSON.stringify(payload) }),
  updateSubtask: (subtaskId, payload) => request(`/tasks/subtasks/${subtaskId}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteSubtask: (subtaskId) => request(`/tasks/subtasks/${subtaskId}`, { method: 'DELETE' }),

  createComment: (taskId, payload) => request(`/tasks/${taskId}/comments`, { method: 'POST', body: JSON.stringify(payload) }),
  deleteComment: (commentId) => request(`/tasks/comments/${commentId}`, { method: 'DELETE' }),
  uploadAttachment: (taskId, file) => {
    const formData = new FormData();
    formData.append('file', file);
    return request(`/tasks/${taskId}/attachments`, { method: 'POST', body: formData });
  },
  deleteAttachment: (attachmentId) => request(`/tasks/attachments/${attachmentId}`, { method: 'DELETE' }),

  getNotifications: () => request('/notifications'),

  getNotificationSettings: () => request('/notifications/settings'),
  getProjectNotificationSettings: (projectId) => request(`/notifications/projects/${projectId}/settings`),
  updateProjectNotificationSettings: (projectId, payload) => request(`/notifications/projects/${projectId}/settings`, { method: 'PATCH', body: JSON.stringify(payload) }),
  updateNotificationSettings: (payload) => request('/notifications/settings', { method: 'PATCH', body: JSON.stringify(payload) }),
  getPushPublicKey: () => request('/notifications/push/public-key'),
  subscribePush: (payload) => request('/notifications/push/subscribe', { method: 'POST', body: JSON.stringify(payload) }),
  unsubscribePush: (payload) => request('/notifications/push/unsubscribe', { method: 'POST', body: JSON.stringify(payload) }),
  sendTestPush: () => request('/notifications/push/test', { method: 'POST' }),
  runNotificationWorker: () => request('/notifications/worker/run', { method: 'POST' }),
  readNotification: (id) => request(`/notifications/${id}/read`, { method: 'POST' }),
  readAllNotifications: () => request('/notifications/read-all', { method: 'POST' }),
  getProjectAudit: (projectId) => request(`/projects/${projectId}/audit`)
};
