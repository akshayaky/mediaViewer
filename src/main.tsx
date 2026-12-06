import React from 'react';
import ReactDOM from 'react-dom/client';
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
