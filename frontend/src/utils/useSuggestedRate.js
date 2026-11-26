import { useEffect, useRef, useState } from 'react';
import axios from 'axios';

// Fills the rate box with the employee's usual rate for the cycle's course when one is set. It only fills an empty
// box (or one still holding the previous suggestion), so a rate someone typed is never overwritten.
// Returns { hourlyRate, course } while a suggestion exists.
export function useSuggestedRate({ enabled, instructorId, cycleId, umbrellaId, value, setValue }) {
  const [suggestion, setSuggestion] = useState(null);
  const last = useRef(null), current = useRef(value);
  current.current = value;
  useEffect(() => {
    setSuggestion(null);
    if (!enabled || !instructorId || (!cycleId && !umbrellaId)) return;
    const controller = new AbortController();
    axios.get(`/employees/${instructorId}/suggested-rate`, { params: { cycleId: cycleId || undefined, umbrellaId: umbrellaId || undefined }, signal: controller.signal })
      .then(({ data }) => {
        const typed = String(current.current ?? '');
        if (typed === '' || typed === String(last.current ?? '')) setValue(data.hourlyRate == null ? '' : String(data.hourlyRate));
        last.current = data.hourlyRate;
        setSuggestion(data.hourlyRate == null ? null : data);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [enabled, instructorId, cycleId, umbrellaId]); // eslint-disable-line react-hooks/exhaustive-deps
  return suggestion;
}
