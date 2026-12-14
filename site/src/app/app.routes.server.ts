import { RenderMode, ServerRoute } from '@angular/ssr';

// Every page is rendered once at build time into a static HTML file.
export const serverRoutes: ServerRoute[] = [{ path: '**', renderMode: RenderMode.Prerender }];
