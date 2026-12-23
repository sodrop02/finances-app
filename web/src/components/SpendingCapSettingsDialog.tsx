import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import TextField from '@mui/material/TextField';
import Button from '@mui/material/Button';
import FormGroup from '@mui/material/FormGroup';
import FormControlLabel from '@mui/material/FormControlLabel';
import Checkbox from '@mui/material/Checkbox';
import Typography from '@mui/material/Typography';
import { useAccounts, useUpdateSpendingCap } from '../lib/queries';
import type { SpendingCapSettings } from '../lib/api';

export function SpendingCapSettingsDialog({
  open,
  onClose,
  settings,
}: {
  open: boolean;
  onClose: () => void;
  settings: SpendingCapSettings;
}) {
  const accounts = useAccounts();
  const update = useUpdateSpendingCap();
  const [capDollars, setCapDollars] = useState(String(settings.capCents / 100));
  const [accountIds, setAccountIds] = useState<string[]>(settings.accountIds);

  // re-sync local state whenever the dialog is (re)opened with fresh settings
  useEffect(() => {
    if (open) {
      setCapDollars(String(settings.capCents / 100));
      setAccountIds(settings.accountIds);
    }
  }, [open, settings]);

  const toggle = (id: string) =>
    setAccountIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const save = () => {
    const capCents = Math.round(parseFloat(capDollars) * 100);
    if (!Number.isFinite(capCents) || capCents < 0) return;
    update.mutate({ capCents, accountIds }, { onSuccess: onClose });
  };

  const grouped = new Map<string, { id: string; name: string }[]>();
  for (const a of accounts.data?.accounts ?? []) {
    const key = a.item.institution ?? 'Other';
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key)!.push({ id: a.id, name: a.name });
  }

  return (
    <Dialog open={open} onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>Spending cap settings</DialogTitle>
      <DialogContent>
        <TextField
          label="Monthly cap"
          type="number"
          size="small"
          fullWidth
          value={capDollars}
          onChange={(e) => setCapDollars(e.target.value)}
          slotProps={{ input: { startAdornment: '$' } }}
          sx={{ mt: 1, mb: 2 }}
        />
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          Accounts included
        </Typography>
        <FormGroup>
          {[...grouped.entries()].map(([institution, accs]) => (
            <Box key={institution} sx={{ mb: 1 }}>
              <Typography variant="caption" color="text.secondary">
                {institution}
              </Typography>
              {accs.map((a) => (
                <FormControlLabel
                  key={a.id}
                  control={
                    <Checkbox size="small" checked={accountIds.includes(a.id)} onChange={() => toggle(a.id)} />
                  }
                  label={a.name}
                  sx={{ display: 'flex', ml: 0 }}
                />
              ))}
            </Box>
          ))}
        </FormGroup>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={save} disabled={update.isPending}>
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}
