import { Navigate, Route, Routes } from 'react-router-dom';
import type { PublicUser } from '@vigiarr/shared';
import { ProjectsList } from './ProjectsList';
import { ProjectDetail } from './ProjectDetail';

/** /proyectos/*: admin only (manages compose, .env and deployments). */
export function ProjectsRoutes({ user }: { user: PublicUser }) {
  const isAdmin = user.role === 'admin';
  if (!isAdmin) return <Navigate to="/" replace />;
  return (
    <div className="flex flex-col flex-1 min-h-0">
      <Routes>
        <Route index element={<ProjectsList />} />
        <Route path=":name" element={<ProjectDetail />} />
      </Routes>
    </div>
  );
}
