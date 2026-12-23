import Grid from '@mui/material/Grid2';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Typography from '@mui/material/Typography';
import Box from '@mui/material/Box';
import Divider from '@mui/material/Divider';
import LinearProgress from '@mui/material/LinearProgress';
import Stack from '@mui/material/Stack';
import Alert from '@mui/material/Alert';
import { useState } from 'react';
import { useAccounts, useItems, useManualAccounts, useSummary } from '../lib/queries';
import { money } from '../lib/api';
import { useHistoryRange } from '../lib/historyRange';
import { PlaidLinkButton } from '../components/PlaidLinkButton';
import { AccountSelect, ALL_ACCOUNTS, accountFilterParams, type AccountFilter } from '../components/AccountSelect';
import { SpendingCapCard } from '../components/SpendingCapCard';

export function Dashboard() {
  const { resolved } = useHistoryRange();
  const [accountFilter, setAccountFilter] = useState<AccountFilter>(ALL_ACCOUNTS);
  const accounts = useAccounts();
  // The top cards always reflect the whole picture, regardless of the
  // "Spending by category" account filter below — otherwise picking one
  // account would misleadingly shrink the headline Income/Spent numbers too.
  const cardsSummary = useSummary({ from: resolved.from, to: resolved.to });
  const categorySummary = useSummary({
    from: resolved.from,
    to: resolved.to,
    ...accountFilterParams(accountFilter),
  });
  const items = useItems();
  const manualAccounts = useManualAccounts();

  const noBanks = items.data && items.data.items.length === 0;

  const netWorth =
    (accounts.data?.accounts.reduce((acc, a) => {
      const bal = a.currentBalance ?? 0;
      // credit/loan balances count against you
      return a.type === 'credit' || a.type === 'loan' ? acc - bal : acc + bal;
    }, 0) ?? 0) +
    (manualAccounts.data?.accounts.reduce((acc, a) => {
      return a.isLiability ? acc - a.balanceCents : acc + a.balanceCents;
    }, 0) ?? 0);

  if (noBanks) {
    return (
      <Stack spacing={2} alignItems="flex-start">
        <Typography variant="h5" fontWeight={700}>
          Welcome
        </Typography>
        <Typography color="text.secondary">
          Connect a bank to start tracking. In Plaid sandbox, use{' '}
          <code>user_good</code> / <code>pass_good</code>.
        </Typography>
        <PlaidLinkButton />
      </Stack>
    );
  }

  return (
    <Stack spacing={3}>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Typography variant="h5" fontWeight={700}>
          Dashboard
        </Typography>
        <PlaidLinkButton />
      </Box>

      {(accounts.isLoading || cardsSummary.isLoading || categorySummary.isLoading) && <LinearProgress />}
      {(cardsSummary.isError || categorySummary.isError) && (
        <Alert severity="error">Failed to load summary</Alert>
      )}

      <Grid container spacing={2}>
        <Grid size={{ xs: 12, sm: 6, md: 4 }}>
          <Card>
            <CardContent>
              <Typography variant="overline" color="text.secondary">
                Spent ({resolved.label})
              </Typography>
              <Typography variant="h4" fontWeight={700} sx={{ mb: 1.5 }}>
                {money(cardsSummary.data?.totalSpent)}
              </Typography>
              <Stack direction="row" divider={<Divider orientation="vertical" flexItem />} spacing={2}>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography variant="caption" color="text.secondary" noWrap display="block">
                    Card purchases
                  </Typography>
                  <Typography variant="subtitle1" fontWeight={600}>
                    {money(cardsSummary.data?.cardSpent)}
                  </Typography>
                </Box>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography variant="caption" color="text.secondary" noWrap display="block">
                    Non-card spending
                  </Typography>
                  <Typography variant="subtitle1" fontWeight={600}>
                    {money(cardsSummary.data?.nonCardSpending)}
                  </Typography>
                </Box>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography variant="caption" color="text.secondary" noWrap display="block">
                    Rent (after roommate)
                  </Typography>
                  <Typography variant="subtitle1" fontWeight={600}>
                    {money(cardsSummary.data?.netRent)}
                  </Typography>
                </Box>
              </Stack>
            </CardContent>
          </Card>
        </Grid>
        <Grid size={{ xs: 12, sm: 6, md: 4 }}>
          <Card>
            <CardContent>
              <Typography variant="overline" color="text.secondary">
                Income ({resolved.label})
              </Typography>
              <Typography variant="h4" fontWeight={700} sx={{ mb: 1.5 }}>
                {money(cardsSummary.data?.totalIncome)}
              </Typography>
              <Stack direction="row" divider={<Divider orientation="vertical" flexItem />} spacing={2}>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography variant="caption" color="text.secondary" noWrap display="block">
                    Payroll
                  </Typography>
                  <Typography variant="subtitle1" fontWeight={600}>
                    {money(cardsSummary.data?.payroll)}
                  </Typography>
                </Box>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography variant="caption" color="text.secondary" noWrap display="block">
                    Interest &amp; bonuses
                  </Typography>
                  <Typography variant="subtitle1" fontWeight={600}>
                    {money(cardsSummary.data?.interestAndBonuses)}
                  </Typography>
                </Box>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography variant="caption" color="text.secondary" noWrap display="block">
                    Gifts &amp; one-time
                  </Typography>
                  <Typography variant="subtitle1" fontWeight={600}>
                    {money(cardsSummary.data?.giftsAndOneTime)}
                  </Typography>
                </Box>
              </Stack>
            </CardContent>
          </Card>
        </Grid>
        <Grid size={{ xs: 12, sm: 6, md: 4 }}>
          <Card>
            <CardContent>
              <Typography variant="overline" color="text.secondary">
                Regular income ({resolved.label})
              </Typography>
              <Typography variant="h4" fontWeight={700} sx={{ mb: 1.5 }}>
                {money(cardsSummary.data?.regularIncome)}
              </Typography>
              <Box>
                <Typography variant="caption" color="text.secondary" noWrap display="block">
                  Regular income − spent
                </Typography>
                <Typography
                  variant="subtitle1"
                  fontWeight={600}
                  color={(cardsSummary.data?.regularIncomeMinusSpent ?? 0) < 0 ? 'error.main' : 'success.main'}
                >
                  {money(cardsSummary.data?.regularIncomeMinusSpent)}
                </Typography>
              </Box>
            </CardContent>
          </Card>
        </Grid>
        <Grid size={{ xs: 12, sm: 6, md: 4 }}>
          <Card>
            <CardContent>
              <Typography variant="overline" color="text.secondary">
                Paybacks ({resolved.label})
              </Typography>
              <Typography variant="h4" fontWeight={700}>
                {money(cardsSummary.data?.paybacks)}
              </Typography>
            </CardContent>
          </Card>
        </Grid>
        <Grid size={{ xs: 12, sm: 6, md: 4 }}>
          <Card>
            <CardContent>
              <Typography variant="overline" color="text.secondary">
                Net worth
              </Typography>
              <Typography variant="h4" fontWeight={700}>
                {money(netWorth)}
              </Typography>
            </CardContent>
          </Card>
        </Grid>
        <Grid size={{ xs: 12, sm: 6, md: 4 }}>
          <Card>
            <CardContent>
              <Typography variant="overline" color="text.secondary">
                Accounts
              </Typography>
              <Typography variant="h4" fontWeight={700}>
                {(accounts.data?.accounts.length ?? 0) + (manualAccounts.data?.accounts.length ?? 0)}
              </Typography>
            </CardContent>
          </Card>
        </Grid>
      </Grid>

      <SpendingCapCard />

      <Card>
        <CardContent>
          <Box
            sx={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: 1,
              justifyContent: 'space-between',
              alignItems: 'center',
              mb: 1,
            }}
          >
            <Typography variant="h6">Spending by category ({resolved.label})</Typography>
            <AccountSelect value={accountFilter} onChange={setAccountFilter} />
          </Box>
          <Stack spacing={1.5} mt={1}>
            {categorySummary.data?.byCategory.map((c) => {
              const pct = categorySummary.data.totalSpent
                ? (c.amount / categorySummary.data.totalSpent) * 100
                : 0;
              return (
                <Box key={c.category}>
                  <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5 }}>
                    <Typography variant="body2">{c.category}</Typography>
                    <Typography variant="body2" color="text.secondary">
                      {money(c.amount)}
                    </Typography>
                  </Box>
                  <LinearProgress variant="determinate" value={pct} sx={{ height: 8, borderRadius: 4 }} />
                </Box>
              );
            })}
            {categorySummary.data?.byCategory.length === 0 && (
              <Typography color="text.secondary">No spending recorded yet.</Typography>
            )}
          </Stack>
        </CardContent>
      </Card>
    </Stack>
  );
}
