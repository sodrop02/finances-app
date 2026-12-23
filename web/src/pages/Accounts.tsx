import { useState } from 'react';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import EditIcon from '@mui/icons-material/Edit';
import DeleteIcon from '@mui/icons-material/Delete';
import { useAccounts, useDeleteManualAccount, useItems, useManualAccounts, useRemoveItem } from '../lib/queries';
import { money, type ManualAccount } from '../lib/api';
import { PlaidLinkButton } from '../components/PlaidLinkButton';
import { ManualAccountDialog } from '../components/ManualAccountDialog';

export function Accounts() {
  const accounts = useAccounts();
  const items = useItems();
  const removeItem = useRemoveItem();
  const manualAccounts = useManualAccounts();
  const deleteManualAccount = useDeleteManualAccount();
  const [dialogAccount, setDialogAccount] = useState<ManualAccount | undefined>(undefined);
  const [dialogOpen, setDialogOpen] = useState(false);

  return (
    <Stack spacing={3}>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Typography variant="h5" fontWeight={700}>
          Accounts
        </Typography>
        <PlaidLinkButton />
      </Box>

      {items.data?.items.map((item) => {
        const itemAccounts = accounts.data?.accounts.filter((a) => a.itemId === item.id) ?? [];
        const needsReauth = item.status !== 'active';
        return (
          <Card key={item.id} sx={needsReauth ? { borderColor: 'warning.main', borderWidth: 1, borderStyle: 'solid' } : undefined}>
            <CardContent>
              <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <Typography variant="h6">{item.institution ?? 'Bank'}</Typography>
                  {needsReauth && <Chip size="small" color="warning" label="Needs reconnection" />}
                </Box>
                <Box sx={{ display: 'flex', gap: 1 }}>
                  {needsReauth && <PlaidLinkButton relinkItemId={item.id} />}
                  <Button
                    color="error"
                    size="small"
                    disabled={removeItem.isPending}
                    onClick={() => {
                      if (confirm(`Disconnect ${item.institution ?? 'this bank'}?`)) {
                        removeItem.mutate(item.id);
                      }
                    }}
                  >
                    Disconnect
                  </Button>
                </Box>
              </Box>
              {needsReauth && (
                <Typography variant="caption" color="text.secondary">
                  Plaid can no longer sync this account — the bank login needs to be re-verified.
                </Typography>
              )}
              <Divider sx={{ my: 1.5 }} />
              <Stack spacing={1}>
                {itemAccounts.map((a) => (
                  <Box key={a.id} sx={{ display: 'flex', justifyContent: 'space-between' }}>
                    <Typography variant="body2">
                      {a.name}
                      {a.mask ? ` ••${a.mask}` : ''}{' '}
                      <Typography component="span" variant="caption" color="text.secondary">
                        {a.subtype ?? a.type}
                      </Typography>
                    </Typography>
                    <Typography variant="body2" fontWeight={600}>
                      {money(a.currentBalance, a.isoCurrencyCode ?? 'USD')}
                    </Typography>
                  </Box>
                ))}
              </Stack>
            </CardContent>
          </Card>
        );
      })}

      {items.data?.items.length === 0 && (
        <Typography color="text.secondary">No banks connected yet.</Typography>
      )}

      <Card>
        <CardContent>
          <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 1.5 }}>
            <Typography variant="h6">Manual accounts</Typography>
            <Button
              size="small"
              onClick={() => {
                setDialogAccount(undefined);
                setDialogOpen(true);
              }}
            >
              Add account
            </Button>
          </Box>
          <Stack spacing={1}>
            {manualAccounts.data?.accounts.map((a) => (
              <Box key={a.id} sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <Typography variant="body2">
                  {a.name}{' '}
                  <Typography component="span" variant="caption" color="text.secondary">
                    {a.type}
                    {a.isLiability ? ' · liability' : ''}
                  </Typography>
                </Typography>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                  <Typography variant="body2" fontWeight={600}>
                    {money(a.balanceCents)}
                  </Typography>
                  <IconButton
                    size="small"
                    onClick={() => {
                      setDialogAccount(a);
                      setDialogOpen(true);
                    }}
                  >
                    <EditIcon fontSize="inherit" />
                  </IconButton>
                  <IconButton
                    size="small"
                    onClick={() => {
                      if (confirm(`Delete ${a.name}?`)) deleteManualAccount.mutate(a.id);
                    }}
                  >
                    <DeleteIcon fontSize="inherit" />
                  </IconButton>
                </Box>
              </Box>
            ))}
            {manualAccounts.data?.accounts.length === 0 && (
              <Typography color="text.secondary">No manual accounts yet.</Typography>
            )}
          </Stack>
        </CardContent>
      </Card>

      <ManualAccountDialog open={dialogOpen} onClose={() => setDialogOpen(false)} account={dialogAccount} />
    </Stack>
  );
}
