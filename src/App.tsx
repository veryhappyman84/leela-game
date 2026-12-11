import { useEffect, useState } from 'react';
import { match, useHashPath } from './ui/router';
import { content } from './content';
import { HomePage } from './pages/HomePage';
import { CatalogPage } from './pages/CatalogPage';
import { CardPage } from './pages/CardPage';
import { SessionsPage } from './pages/SessionsPage';
import { NewSessionPage } from './pages/NewSessionPage';
import { SessionPage } from './pages/SessionPage';
import { JourneyPage } from './pages/JourneyPage';
import { SettingsPage } from './pages/SettingsPage';

function useOnline() {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(navigator.onLine);
    window.addEventListener('online', on);
    window.addEventListener('offline', on);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', on);
    };
  }, []);
  return online;
}

function Route({ path }: { path: string }) {
  let m: Record<string, string> | null;
  if ((m = match('/cards/:id', path))) return <CardPage id={Number(m.id)} />;
  if (match('/cards', path)) return <CatalogPage />;
  if (match('/sessions/new', path)) return <NewSessionPage />;
  if ((m = match('/sessions/:sid/p/:pid', path))) return <JourneyPage sessionId={m.sid} participantId={m.pid} />;
  if ((m = match('/sessions/:id', path))) return <SessionPage id={m.id} />;
  if (match('/sessions', path)) return <SessionsPage />;
  if (match('/settings', path)) return <SettingsPage />;
  return <HomePage />;
}

export function App() {
  const path = useHashPath();
  const online = useOnline();
  const section = path.split('/')[1] ?? '';
  return (
    <>
      <header className="topbar">
        <a href="#/" className="brand">LEELA AI</a>
        <nav aria-label="Основная навигация">
          <a href="#/" aria-current={section === '' ? 'page' : undefined}>История и правила</a>
          <a href="#/cards" aria-current={section === 'cards' ? 'page' : undefined}>Карточки</a>
          <a href="#/sessions" aria-current={section === 'sessions' ? 'page' : undefined}>Сессии</a>
          <a href="#/settings" aria-current={section === 'settings' ? 'page' : undefined}>Настройки AI</a>
        </nav>
        <span className={online ? 'net net-on' : 'net net-off'} role="status">
          {online ? 'В сети' : 'Офлайн'}
        </span>
      </header>
      <div className="draft-banner" role="note">
        Черновик контента {content.contentVersion}: не проверенный исторический источник. Полные правила поля не проверены —
        только ручной журнал.
      </div>
      <main>
        <Route path={path} />
      </main>
    </>
  );
}
