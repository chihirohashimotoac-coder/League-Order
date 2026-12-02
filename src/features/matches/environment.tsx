import { createContext, useContext } from 'react';
import { MatchesApi } from './api';

/**
 * How the match screens reach n01: the public read API through the app's audited transport (a
 * context, so a test could provide another factory; none does today). One API instance is made
 * per screen visit / refresh.
 */
export type MatchesApiFactory = (options?: { maxRequests?: number }) => MatchesApi;

const defaultFactory: MatchesApiFactory = (options) => new MatchesApi(options);

const MatchesApiContext = createContext<MatchesApiFactory>(defaultFactory);

export function useMatchesApiFactory(): MatchesApiFactory {
  return useContext(MatchesApiContext);
}
