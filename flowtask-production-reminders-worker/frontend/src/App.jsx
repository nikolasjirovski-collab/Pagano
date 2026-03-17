import { AuthPage } from './components/AuthPage';
import { Dashboard } from './components/Dashboard';
import { useAuth } from './context/AuthContext';

export default function App() {
  const { user, loading } = useAuth();

  if (loading) {
    return <div className="center-screen">Загрузка...</div>;
  }

  return user ? <Dashboard /> : <AuthPage />;
}
