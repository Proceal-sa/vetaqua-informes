import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { VeterinarioPage } from './pages/VeterinarioPage';
import { AdminPage } from './pages/AdminPage';

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<VeterinarioPage />} />
        <Route path="/admin" element={<AdminPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}

export default App;
