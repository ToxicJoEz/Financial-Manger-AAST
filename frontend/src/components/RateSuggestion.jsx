// Under a rate box: where the suggested rate comes from, and a way back to it after it was changed.
export default function RateSuggestion({ suggestion, value, onUse }) {
  if (!suggestion) return null;
  const rate = Number(suggestion.hourlyRate).toLocaleString();
  const same = String(value ?? '') !== '' && Number(value) === Number(suggestion.hourlyRate);
  return <small className="rate-suggestion">{same
    ? <>Suggested from the employee’s usual rate for {suggestion.course || 'this course'}. You can change it.</>
    : <>Usual rate for {suggestion.course || 'this course'}: <b>{rate} EGP / hr</b> <button type="button" className="text-button" onClick={() => onUse(String(suggestion.hourlyRate))}>Use it</button></>}</small>;
}
