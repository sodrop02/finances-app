import { useState } from 'react';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import LinearProgress from '@mui/material/LinearProgress';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import Chip from '@mui/material/Chip';
import Skeleton from '@mui/material/Skeleton';
import EditIcon from '@mui/icons-material/Edit';
import { useSpendingCap } from '../lib/queries';
import { money } from '../lib/api';
import { SpendingCapSettingsDialog } from './SpendingCapSettingsDialog';

const STATUS_COLOR = { green: 'success', yellow: 'warning', red: 'error' } as const;
const STATUS_LABEL = { green: 'On track', yellow: 'Trending over', red: 'Over cap' } as const;

export function SpendingCapCard() {
  const [editing, setEditing] = useState(false);
  const cap = useSpendingCap();

  if (cap.isLoading || !cap.data) {
    return (
      <Card>
        <CardContent>
          <Skeleton width={160} />
          <Skeleton height={40} sx={{ mt: 1 }} />
        </CardContent>
      </Card>
    );
  }

  const d = cap.data;
  const pct = d.capCents > 0 ? Math.min(100, (d.spentCents / d.capCents) * 100) : 0;
  const color = STATUS_COLOR[d.status];

  return (
    <Card>
      <CardContent>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 0.5 }}>
          <Typography variant="overline" color="text.secondary">
            Spending cap — {d.monthLabel}
          </Typography>
          <IconButton size="small" onClick={() => setEditing(true)} aria-label="Edit spending cap settings">
            <EditIcon fontSize="inherit" />
          </IconButton>
        </Box>

        <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1, mb: 1 }}>
          <Typography variant="h5" fontWeight={700}>
            {money(d.spentCents)}
          </Typography>
          <Typography color="text.secondary">of {money(d.capCents)}</Typography>
          <Chip size="small" color={color} label={STATUS_LABEL[d.status]} sx={{ ml: 'auto' }} />
        </Box>

        <LinearProgress
          variant="determinate"
          value={pct}
          color={color}
          sx={{ height: 8, borderRadius: 4, mb: 1.5 }}
        />

        <Stack direction="row" spacing={3} flexWrap="wrap" sx={{ mb: 2 }}>
          <Stat label="Remaining" value={money(d.remainingCents)} />
          <Stat label={`Per day (${d.remainingDays} left)`} value={money(d.remainingPerDayCents)} />
          <Stat label="Projected" value={money(d.projectedCents)} />
        </Stack>

        <Typography variant="caption" color="text.secondary">
          Last 3 months
        </Typography>
        <Stack direction="row" spacing={3} sx={{ mt: 0.5 }}>
          {d.priorMonths.map((m) => (
            <Box key={m.label}>
              <Typography variant="caption" color="text.secondary" display="block">
                {m.label.split(' ')[0]}
              </Typography>
              <Typography variant="body2" fontWeight={600}>
                {money(m.spentCents)}
              </Typography>
            </Box>
          ))}
        </Stack>
      </CardContent>

      <SpendingCapSettingsDialog open={editing} onClose={() => setEditing(false)} settings={d} />
    </Card>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Box>
      <Typography variant="caption" color="text.secondary" display="block">
        {label}
      </Typography>
      <Typography variant="body2" fontWeight={600}>
        {value}
      </Typography>
    </Box>
  );
}
