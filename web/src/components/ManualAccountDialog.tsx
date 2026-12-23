import { useEffect, useState } from 'react';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import TextField from '@mui/material/TextField';
import Button from '@mui/material/Button';
import FormControlLabel from '@mui/material/FormControlLabel';
import Checkbox from '@mui/material/Checkbox';
import Stack from '@mui/material/Stack';
import { useCreateManualAccount, useUpdateManualAccount } from '../lib/queries';
import type { ManualAccount } from '../lib/api';

export function ManualAccountDialog({
  open,
  onClose,
  account,
}: {
  open: boolean;
  onClose: () => void;
  // omitted when creating a new account
  account?: ManualAccount;
}) {
  const create = useCreateManualAccount();
  const update = useUpdateManualAccount();
  const [name, setName] = useState(account?.name ?? '');
  const [type, setType] = useState(account?.type ?? '');
  const [balanceDollars, setBalanceDollars] = useState(String((account?.balanceCents ?? 0) / 100));
  const [isLiability, setIsLiability] = useState(account?.isLiability ?? false);

  useEffect(() => {
    if (open) {
      setName(account?.name ?? '');
      setType(account?.type ?? '');
      setBalanceDollars(String((account?.balanceCents ?? 0) / 100));
      setIsLiability(account?.isLiability ?? false);
    }
  }, [open, account]);

  const pending = create.isPending || update.isPending;

  const save = () => {
    const balanceCents = Math.round(parseFloat(balanceDollars) * 100);
    if (!name.trim() || !type.trim() || !Number.isFinite(balanceCents)) return;
    const input = { name: name.trim(), type: type.trim(), balanceCents, isLiability };
    if (account) {
      update.mutate({ id: account.id, ...input }, { onSuccess: onClose });
    } else {
      create.mutate(input, { onSuccess: onClose });
    }
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>{account ? 'Edit account' : 'Add manual account'}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 1 }}>
          <TextField label="Name" size="small" fullWidth value={name} onChange={(e) => setName(e.target.value)} />
          <TextField label="Type" size="small" fullWidth value={type} onChange={(e) => setType(e.target.value)} />
          <TextField
            label="Balance"
            type="number"
            size="small"
            fullWidth
            value={balanceDollars}
            onChange={(e) => setBalanceDollars(e.target.value)}
            slotProps={{ input: { startAdornment: '$' } }}
          />
          <FormControlLabel
            control={<Checkbox checked={isLiability} onChange={(e) => setIsLiability(e.target.checked)} />}
            label="Counts against net worth (liability)"
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={save} disabled={pending}>
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}
