import { render } from 'solid-js/web';
import { App } from './App';
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import './styles.css';
import './terminal.css';

const root = document.getElementById('root');
if (!root) {
  throw new Error('NEXUS root element (#root) is missing from index.html');
}

render(() => <App />, root);

// Offline last view: register the service worker in production builds only.
// It caches the app shell and the last good /data/ files; live API origins
// are never cached. Registration failure is harmless and ignored.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => undefined);
  });
}
