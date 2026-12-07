import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { createAppRouter } from './router';
import { mountSplash } from './splash';
import { startActivity } from './activity';
import './styles.css';
// Spectral (OFL-1.1, bundled; the CSP allows fonts only from the app itself) is the Grimoire theme's serif.
import '@fontsource/spectral/400.css';
import '@fontsource/spectral/500.css';
import '@fontsource/spectral/600.css';
import './themes/grimoire.css';

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root element');

// The splash goes up first (and shows the hidden window), then the app renders behind it.
mountSplash();
startActivity();

createRoot(container).render(
  <StrictMode>
    <App router={createAppRouter()} />
  </StrictMode>,
);
