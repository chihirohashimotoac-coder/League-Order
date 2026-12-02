import { createContext, useContext } from 'react';
import { MatchesApi } from './api';

/**
 * 試合の画面が n01 を読む方法: アプリの確認済みの経路で公開 Read API を読む (context なので、テストから別の
 * 作り方を渡せる。今は渡しているところはない)。API は画面を開くたび・更新のたびに 1 つ作る。
 */
export type MatchesApiFactory = (options?: { maxRequests?: number }) => MatchesApi;

const defaultFactory: MatchesApiFactory = (options) => new MatchesApi(options);

const MatchesApiContext = createContext<MatchesApiFactory>(defaultFactory);

export function useMatchesApiFactory(): MatchesApiFactory {
  return useContext(MatchesApiContext);
}
