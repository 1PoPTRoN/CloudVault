import { Navigate, Outlet } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

export default function PrivateRoute() {
  const { token, authLoading } = useAuth();
  if (authLoading) return null;
  return token ? <Outlet /> : <Navigate to="/login" replace />;
}
