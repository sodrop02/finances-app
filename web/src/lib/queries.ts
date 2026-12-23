import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  api,
  type Account,
  type AmountBucket,
  type ManualAccount,
  type PlaidItem,
  type Summary,
  type SpendingCap,
  type SpendingCapSettings,
  type SyncResult,
  type Transaction,
} from './api';

export function useAuth() {
  return useQuery({
    queryKey: ['auth'],
    queryFn: () => api.get<{ authenticated: boolean }>('/api/auth/me'),
  });
}

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (password: string) => api.post('/api/auth/login', { password }),
    onSuccess: () => qc.invalidateQueries(),
  });
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post('/api/auth/logout'),
    onSuccess: () => qc.invalidateQueries(),
  });
}

export function useAccounts() {
  return useQuery({
    queryKey: ['accounts'],
    queryFn: () => api.get<{ accounts: Account[] }>('/api/accounts'),
  });
}

export function useSummary(params: {
  from: string;
  to?: string;
  accountId?: string;
  itemId?: string;
}) {
  const qs = new URLSearchParams({ from: params.from });
  if (params.to) qs.set('to', params.to);
  if (params.accountId) qs.set('accountId', params.accountId);
  if (params.itemId) qs.set('itemId', params.itemId);
  return useQuery({
    queryKey: ['summary', params],
    queryFn: () => api.get<Summary>(`/api/summary?${qs.toString()}`),
  });
}

export function useTransactions(params: {
  page: number;
  pageSize: number;
  accountId?: string;
  itemId?: string;
  search?: string;
  sortField?: string;
  sortOrder?: 'asc' | 'desc';
  /** selected amount-bucket `min` markers (dollars) — matches any of them (OR) */
  amountBuckets?: number[];
  /** history window, ISO dates (YYYY-MM-DD) — `to` omitted means "through now" */
  from?: string;
  to?: string;
  /** 'out' = money spent (red), 'in' = money gained (green) */
  flow?: 'all' | 'out' | 'in';
}) {
  const search = new URLSearchParams({
    page: String(params.page),
    pageSize: String(params.pageSize),
  });
  if (params.accountId) search.set('accountId', params.accountId);
  if (params.itemId) search.set('itemId', params.itemId);
  if (params.from) search.set('from', params.from);
  if (params.to) search.set('to', params.to);
  if (params.search) search.set('search', params.search);
  if (params.sortField) search.set('sortField', params.sortField);
  if (params.sortOrder) search.set('sortOrder', params.sortOrder);
  if (params.amountBuckets?.length) search.set('amountBuckets', params.amountBuckets.join(','));
  if (params.flow && params.flow !== 'all') search.set('flow', params.flow);
  return useQuery({
    queryKey: ['transactions', params],
    queryFn: () =>
      api.get<{ rows: Transaction[]; total: number }>(`/api/transactions?${search.toString()}`),
    // keep showing the current page's rows while the next page loads, instead
    // of briefly dropping to rows:[] / total:0 — which was making the DataGrid
    // clamp its pagination back to page 1 on every page change
    placeholderData: keepPreviousData,
  });
}

export function useTransactionBuckets(params: {
  accountId?: string;
  itemId?: string;
  search?: string;
  from?: string;
  to?: string;
}) {
  const search = new URLSearchParams();
  if (params.accountId) search.set('accountId', params.accountId);
  if (params.itemId) search.set('itemId', params.itemId);
  if (params.from) search.set('from', params.from);
  if (params.to) search.set('to', params.to);
  if (params.search) search.set('search', params.search);
  const qs = search.toString();
  return useQuery({
    queryKey: ['transaction-buckets', params],
    queryFn: () => api.get<{ buckets: AmountBucket[] }>(`/api/transactions/buckets${qs ? `?${qs}` : ''}`),
    placeholderData: keepPreviousData,
  });
}

export function useItems() {
  return useQuery({
    queryKey: ['items'],
    queryFn: () => api.get<{ items: PlaidItem[] }>('/api/plaid/items'),
  });
}

export function useCreateLinkToken() {
  return useMutation({
    // omit itemId for a brand-new bank connection; pass it for update-mode (re-auth)
    mutationFn: (itemId?: string) =>
      api.post<{ link_token: string }>('/api/plaid/link-token', itemId ? { itemId } : undefined),
  });
}

export function useExchangeToken() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      public_token: string;
      institution?: { institution_id?: string; name?: string };
    }) => api.post('/api/plaid/exchange', input),
    onSuccess: () => qc.invalidateQueries(),
  });
}

export function useRelinkComplete() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (itemId: string) => api.post(`/api/plaid/items/${itemId}/relink-complete`),
    onSuccess: () => qc.invalidateQueries(),
  });
}

export function useSync() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<SyncResult>('/api/plaid/sync'),
    onSuccess: () => qc.invalidateQueries(),
  });
}

export function useSpendingCap() {
  return useQuery({
    queryKey: ['spending-cap'],
    queryFn: () => api.get<SpendingCap>('/api/spending-cap'),
  });
}

export function useUpdateSpendingCap() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (settings: SpendingCapSettings) => api.put<SpendingCapSettings>('/api/settings/spending-cap', settings),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['spending-cap'] }),
  });
}

export function useSetReimbursable() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reimbursable, shareCents }: { id: string; reimbursable: boolean; shareCents?: number }) =>
      api.patch<{ transaction: Transaction }>(`/api/transactions/${id}/reimbursable`, { reimbursable, shareCents }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['transactions'] });
      qc.invalidateQueries({ queryKey: ['spending-cap'] });
      qc.invalidateQueries({ queryKey: ['summary'] });
    },
  });
}

export function useSetCountAsIncome() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, countAsIncome }: { id: string; countAsIncome: boolean }) =>
      api.patch<{ transaction: Transaction }>(`/api/transactions/${id}/count-as-income`, { countAsIncome }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['transactions'] });
      qc.invalidateQueries({ queryKey: ['summary'] });
    },
  });
}

export function useManualAccounts() {
  return useQuery({
    queryKey: ['manual-accounts'],
    queryFn: () => api.get<{ accounts: ManualAccount[] }>('/api/manual-accounts'),
  });
}

export function useCreateManualAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; type: string; balanceCents: number; isLiability?: boolean }) =>
      api.post<{ account: ManualAccount }>('/api/manual-accounts', input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['manual-accounts'] }),
  });
}

export function useUpdateManualAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...input }: { id: string; name?: string; type?: string; balanceCents?: number; isLiability?: boolean }) =>
      api.patch<{ account: ManualAccount }>(`/api/manual-accounts/${id}`, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['manual-accounts'] }),
  });
}

export function useDeleteManualAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.del(`/api/manual-accounts/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['manual-accounts'] }),
  });
}

export function useRemoveItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.del(`/api/plaid/items/${id}`),
    onSuccess: () => qc.invalidateQueries(),
  });
}
