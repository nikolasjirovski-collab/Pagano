import { useEffect, useState } from 'react';
import { api } from '../api';
import { useAuth } from '../context/AuthContext';

export function AuthPage() {
  const { login, register } = useAuth();
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [forgotEmail, setForgotEmail] = useState('');
  const [verifyEmail, setVerifyEmail] = useState('');
  const [resetForm, setResetForm] = useState({ token: '', password: '' });
  const [verifyToken, setVerifyToken] = useState('');
  const [pendingInvite, setPendingInvite] = useState('');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const resetToken = params.get('resetToken');
    const emailToken = params.get('verifyToken');
    const inviteToken = params.get('inviteToken');
    if (resetToken) {
      setMode('reset');
      setResetForm((prev) => ({ ...prev, token: resetToken }));
    }
    if (emailToken) {
      setMode('verify');
      setVerifyToken(emailToken);
      handleVerifyToken(emailToken);
    }
    if (inviteToken) {
      localStorage.setItem('flowtask_pending_invite', inviteToken);
      setPendingInvite(inviteToken);
      setInfo('Приглашение сохранено. Войдите или зарегистрируйтесь, и оно применится автоматически.');
    }
  }, []);

  async function handleVerifyToken(token = verifyToken) {
    setError('');
    setInfo('');
    setSubmitting(true);
    try {
      const data = await api.verifyEmail({ token });
      setInfo(data.message);
      window.history.replaceState({}, '', window.location.pathname);
      setMode('login');
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setInfo('');
    setSubmitting(true);
    try {
      if (mode === 'login') {
        await login({ email: form.email, password: form.password });
      } else if (mode === 'register') {
        const data = await register(form);
        setInfo(data.verificationUrl ? `Аккаунт создан. Подтвердите email. Ссылка для dev: ${data.verificationUrl}` : data.message);
        setVerifyEmail(form.email);
        setMode('resend');
      } else if (mode === 'forgot') {
        const data = await api.forgotPassword({ email: forgotEmail });
        setInfo(data.resetUrl ? `Ссылка для сброса (dev): ${data.resetUrl}` : data.message);
      } else if (mode === 'reset') {
        const data = await api.resetPassword(resetForm);
        setInfo(data.message);
        setMode('login');
        window.history.replaceState({}, '', window.location.pathname);
      } else if (mode === 'resend') {
        const data = await api.resendVerification({ email: verifyEmail });
        setInfo(data.verificationUrl ? `Письмо отправлено. Ссылка для dev: ${data.verificationUrl}` : data.message);
      } else if (mode === 'verify') {
        await handleVerifyToken();
      }
    } catch (err) {
      if (err.code === 'EMAIL_NOT_VERIFIED') {
        setVerifyEmail(form.email);
        setMode('resend');
        setInfo('Сначала подтвердите email. Можно отправить письмо повторно.');
      } else {
        setError(err.message);
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="auth-shell">
      <div className="auth-card card">
        <div className="brand">FlowTask</div>
        <h1>{
          mode === 'login' ? 'Вход' :
          mode === 'register' ? 'Регистрация' :
          mode === 'forgot' ? 'Восстановление пароля' :
          mode === 'reset' ? 'Новый пароль' :
          mode === 'verify' ? 'Подтверждение email' :
          'Отправить письмо повторно'
        }</h1>
        <p className="muted">Production-версия с подтверждением email, live-sync, ролями, совместными проектами и presence.</p>

        <form onSubmit={handleSubmit} className="stack-gap">
          {mode === 'register' && (
            <input
              placeholder="Имя"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              required
            />
          )}

          {(mode === 'login' || mode === 'register') && (
            <>
              <input
                type="email"
                placeholder="Email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                required
              />
              <input
                type="password"
                placeholder="Пароль"
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                minLength={8}
                required
              />
            </>
          )}

          {mode === 'forgot' && (
            <input
              type="email"
              placeholder="Email аккаунта"
              value={forgotEmail}
              onChange={(e) => setForgotEmail(e.target.value)}
              required
            />
          )}

          {mode === 'reset' && (
            <>
              <input
                placeholder="Токен сброса"
                value={resetForm.token}
                onChange={(e) => setResetForm({ ...resetForm, token: e.target.value })}
                required
              />
              <input
                type="password"
                placeholder="Новый пароль"
                value={resetForm.password}
                onChange={(e) => setResetForm({ ...resetForm, password: e.target.value })}
                minLength={8}
                required
              />
            </>
          )}

          {mode === 'verify' && (
            <input
              placeholder="Токен подтверждения"
              value={verifyToken}
              onChange={(e) => setVerifyToken(e.target.value)}
              required
            />
          )}

          {mode === 'resend' && (
            <input
              type="email"
              placeholder="Email аккаунта"
              value={verifyEmail}
              onChange={(e) => setVerifyEmail(e.target.value)}
              required
            />
          )}

          {error && <div className="error-box">{error}</div>}
          {info && <div className="info-box">{info}</div>}

          <button className="primary-btn" disabled={submitting}>
            {submitting ? 'Подождите...' :
              mode === 'login' ? 'Войти' :
              mode === 'register' ? 'Создать аккаунт' :
              mode === 'forgot' ? 'Отправить ссылку' :
              mode === 'reset' ? 'Сменить пароль' :
              mode === 'verify' ? 'Подтвердить email' :
              'Отправить письмо ещё раз'}
          </button>
        </form>

        <div className="auth-actions-list">
          {mode !== 'login' && <button className="ghost-btn" onClick={() => setMode('login')}>Вернуться ко входу</button>}
          {mode === 'login' && <button className="ghost-btn" onClick={() => setMode('register')}>Нет аккаунта? Зарегистрироваться</button>}
          {mode === 'login' && <button className="ghost-btn" onClick={() => setMode('forgot')}>Забыли пароль?</button>}
          {mode === 'login' && <button className="ghost-btn" onClick={() => setMode('verify')}>Уже есть токен подтверждения?</button>}
          {mode === 'register' && <button className="ghost-btn" onClick={() => { setVerifyEmail(form.email); setMode('resend'); }}>Отправить письмо подтверждения повторно</button>}
        </div>
      </div>
    </div>
  );
}
