import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Root } from './Root';
import { watchActivity } from './lib/activity';
import { installPressResponse } from './lib/pressResponse';
import { retryQuery } from './lib/refusals';
import './styles.css';
import './schemes.css';
import './schemeEditor.css';

const client = new QueryClient({ defaultOptions: { queries: { retry: retryQuery } } });
// for the usage report: whether someone is using the page (lib/activity.ts)
watchActivity();
// the filled buttons show that they were pressed, with the pointer or with enter (lib/pressResponse.ts)
installPressResponse();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={client}>
      <Root />
    </QueryClientProvider>
  </React.StrictMode>,
);
