import { useEffect, useState } from 'react';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import TextField from '@mui/material/TextField';
import Chip from '@mui/material/Chip';
import Checkbox from '@mui/material/Checkbox';
import Tooltip from '@mui/material/Tooltip';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Box from '@mui/material/Box';
import { DataGrid, type GridColDef, type GridPaginationModel, type GridSortModel } from '@mui/x-data-grid';
import { useSetCountAsIncome, useSetReimbursable, useTransactions } from '../lib/queries';
import { formatDate, money, type Transaction } from '../lib/api';
import { useHistoryRange } from '../lib/historyRange';
import { AmountBuckets, type BucketSelection } from '../components/AmountBuckets';
import { AccountSelect, ALL_ACCOUNTS, accountFilterParams, type AccountFilter } from '../components/AccountSelect';

// Only a purchase that counts as real spending can be reimbursable (a
// refund can't be "paid back", and a card payment/transfer was never
// "spending" in the first place) — `countsAsSpending` is computed
// server-side so this rule lives in one place.
function ReimbursableCell({ row }: { row: Transaction }) {
  const setReimbursable = useSetReimbursable();
  if (!row.countsAsSpending) return null;
  return (
    <Tooltip title="Friends are paying me back">
      <Checkbox
        size="small"
        checked={row.reimbursable}
        onChange={(e) =>
          setReimbursable.mutate({ id: row.id, reimbursable: e.target.checked, shareCents: row.reimbursableShareCents })
        }
      />
    </Tooltip>
  );
}

// Hidden on rows where it has no effect (roommate payments, card refunds,
// card payments, internal transfers, investment accounts, outflows) —
// `canCountAsIncome` is computed server-side so this rule lives in one place.
function CountAsIncomeCell({ row }: { row: Transaction }) {
  const setCountAsIncome = useSetCountAsIncome();
  if (!row.canCountAsIncome) return null;
  return (
    <Tooltip title="Count as income (not a payback)">
      <Checkbox
        size="small"
        checked={row.countAsIncome}
        onChange={(e) => setCountAsIncome.mutate({ id: row.id, countAsIncome: e.target.checked })}
      />
    </Tooltip>
  );
}

// Editable "my share" amount — only the share counts toward spend once a row
// is marked reimbursable. Commits on blur/Enter, in dollars.
function ShareCell({ row }: { row: Transaction }) {
  const setReimbursable = useSetReimbursable();
  const [value, setValue] = useState(String(row.reimbursableShareCents / 100));

  useEffect(() => {
    setValue(String(row.reimbursableShareCents / 100));
  }, [row.reimbursableShareCents]);

  const commit = () => {
    const cents = Math.round(parseFloat(value) * 100);
    if (Number.isFinite(cents) && cents >= 0 && cents !== row.reimbursableShareCents) {
      setReimbursable.mutate({ id: row.id, reimbursable: true, shareCents: cents });
    } else {
      setValue(String(row.reimbursableShareCents / 100));
    }
  };

  if (!row.countsAsSpending) return null;

  return (
    <TextField
      size="small"
      variant="standard"
      type="number"
      disabled={!row.reimbursable}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      slotProps={{ input: { startAdornment: '$' } }}
      sx={{ width: 90 }}
    />
  );
}

const columns: GridColDef[] = [
  {
    field: 'date',
    headerName: 'Date',
    width: 120,
    valueFormatter: (value) => formatDate(value as string),
  },
  { field: 'name', headerName: 'Description', flex: 1, minWidth: 200 },
  {
    field: 'category',
    headerName: 'Category',
    width: 170,
    renderCell: (params) => {
      const row = params.row as Transaction;
      if (row.amount > 0 && !row.countsAsSpending) {
        return (
          <Tooltip title={row.notCountedReason ?? 'Not counted'}>
            <Chip size="small" label="Not counted" variant="outlined" sx={{ opacity: 0.7 }} />
          </Tooltip>
        );
      }
      return params.value ? <Chip size="small" label={params.value} variant="outlined" /> : null;
    },
  },
  {
    field: 'account',
    headerName: 'Account',
    width: 150,
    valueGetter: (_value, row) => row.account?.name,
  },
  {
    field: 'amount',
    headerName: 'Amount',
    width: 130,
    type: 'number',
    // Plaid: positive = money out. Show outflow as negative, in red.
    valueFormatter: (value) => money(-(value as number)),
    cellClassName: (params) => ((params.value as number) > 0 ? 'outflow' : 'inflow'),
  },
  {
    field: 'reimbursable',
    headerName: 'Reimb.',
    width: 80,
    sortable: false,
    renderCell: (params) => <ReimbursableCell row={params.row} />,
  },
  {
    field: 'reimbursableShareCents',
    headerName: 'My share',
    width: 110,
    sortable: false,
    renderCell: (params) => <ShareCell row={params.row} />,
  },
  {
    field: 'countAsIncome',
    headerName: 'Income',
    width: 80,
    sortable: false,
    renderCell: (params) => <CountAsIncomeCell row={params.row} />,
  },
];

type Flow = 'all' | 'out' | 'in';

export function Transactions() {
  const [search, setSearch] = useState('');
  const [pagination, setPagination] = useState<GridPaginationModel>({ page: 0, pageSize: 50 });
  const [sortModel, setSortModel] = useState<GridSortModel>([{ field: 'date', sort: 'desc' }]);
  const [buckets, setBuckets] = useState<BucketSelection[]>([]);
  const [accountFilter, setAccountFilter] = useState<AccountFilter>(ALL_ACCOUNTS);
  const [flow, setFlow] = useState<Flow>('all');

  const { resolved } = useHistoryRange();
  const accountParams = accountFilterParams(accountFilter);

  const { data, isLoading } = useTransactions({
    page: pagination.page,
    pageSize: pagination.pageSize,
    from: resolved.from,
    to: resolved.to,
    search: search || undefined,
    ...accountParams,
    sortField: sortModel[0]?.field,
    sortOrder: sortModel[0]?.sort ?? undefined,
    amountBuckets: buckets.length ? buckets.map((b) => b.min) : undefined,
    flow,
  });

  const resetPage = () => setPagination((p) => ({ ...p, page: 0 }));

  return (
    <Stack spacing={2}>
      <Typography variant="h5" fontWeight={700}>
        Transactions
      </Typography>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
        <TextField
          size="small"
          label="Search description"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            resetPage();
          }}
          sx={{ flex: 1, maxWidth: { sm: 320 } }}
        />
        <AccountSelect
          value={accountFilter}
          onChange={(f) => {
            setAccountFilter(f);
            resetPage();
          }}
        />
        <ToggleButtonGroup
          size="small"
          exclusive
          value={flow}
          onChange={(_, v: Flow | null) => {
            if (!v) return;
            setFlow(v);
            // bucket ranges only describe money spent — clear a selection
            // that would otherwise silently zero out the "money gained" view
            if (v === 'in') setBuckets([]);
            resetPage();
          }}
        >
          <ToggleButton value="all">All</ToggleButton>
          <ToggleButton value="out" sx={{ color: 'error.main', '&.Mui-selected': { color: 'error.main' } }}>
            <Box sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: 'error.main', mr: 1 }} />
            Spent
          </ToggleButton>
          <ToggleButton value="in" sx={{ color: 'success.main', '&.Mui-selected': { color: 'success.main' } }}>
            <Box sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: 'success.main', mr: 1 }} />
            Gained
          </ToggleButton>
        </ToggleButtonGroup>
      </Stack>
      {flow !== 'in' && (
        <AmountBuckets
          from={resolved.from}
          to={resolved.to}
          search={search || undefined}
          {...accountParams}
          selected={buckets}
          onToggle={(b) => {
            setBuckets((prev) =>
              prev.some((s) => s.min === b.min && s.max === b.max)
                ? prev.filter((s) => !(s.min === b.min && s.max === b.max))
                : [...prev, { min: b.min, max: b.max }],
            );
            resetPage();
          }}
          onClear={() => {
            setBuckets([]);
            resetPage();
          }}
        />
      )}
      <div style={{ width: '100%' }}>
        <DataGrid
          rows={data?.rows ?? []}
          columns={columns}
          loading={isLoading}
          rowCount={data?.total ?? 0}
          paginationMode="server"
          paginationModel={pagination}
          onPaginationModelChange={setPagination}
          pageSizeOptions={[25, 50, 100]}
          sortingMode="server"
          sortModel={sortModel}
          onSortModelChange={(model) => {
            setSortModel(model);
            setPagination((p) => ({ ...p, page: 0 }));
          }}
          disableRowSelectionOnClick
          density="compact"
          getRowClassName={(params) =>
            (params.row as Transaction).amount > 0 && !(params.row as Transaction).countsAsSpending
              ? 'not-counted-row'
              : ''
          }
          sx={{
            '& .outflow': { color: 'error.main' },
            '& .inflow': { color: 'success.main' },
            '& .not-counted-row': { opacity: 0.55 },
          }}
        />
      </div>
    </Stack>
  );
}
