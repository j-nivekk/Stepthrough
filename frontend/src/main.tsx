import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Root } from './Root';
import { watchActivity } from './lib/activity';
import './styles.css';

const client = new QueryClient();
// for the usage report: whether someone is using the page (lib/activity.ts)
watchActivity();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={client}>
      <Root />
    </QueryClientProvider>
  </React.StrictMode>,
);
