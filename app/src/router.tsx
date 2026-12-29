import React from 'react';
import { createHashRouter, RouterProvider } from 'react-router-dom';
import { AppShell } from './AppShell';
import { ToastProvider } from './contexts/ToastContext';
import { Editor } from './windows/Editor';
import { ThemeDemo } from './components/ThemeDemo';
import Settings from './windows/Settings';
import About from './windows/About';
import { TestDragDrop } from './test-drag-drop';

const router = createHashRouter(
  [
    {
      path: '/',
      element: <AppShell />,
      children: [
        {
          index: true,
          element: <Editor />
        },
        {
          path: 'editor',
          element: <Editor />
        },
        {
          path: 'theme-demo',
          element: <ThemeDemo />
        },
        {
          path: 'test-drag-drop',
          element: <TestDragDrop />
        },
        {
          path: 'settings',
          element: <Settings />
        },
        {
          path: 'about',
          element: <About />
        }
      ]
    }
  ]
);

export const AppRouter: React.FC = () => {
  return (
    <ToastProvider>
      <RouterProvider router={router} />
    </ToastProvider>
  );
};
