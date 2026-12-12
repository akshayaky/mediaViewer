import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource/oswald/700.css';
import '@fontsource/orbitron/700.css';
import '@fontsource/cinzel/700.css';
import '@fontsource/playfair-display/700.css';
import '@fontsource/fredoka/700.css';
import App from './App';
import { TvModeProvider } from './tv/TvModeContext';
import './index.css';

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <TvModeProvider>
      <App />
    </TvModeProvider>
  </React.StrictMode>
);
