import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useLoad } from '../../src/components/ui.jsx';

window.resolveRequests = {};
function RequestFixture() {
  const [id, setId] = useState('first');
  const [data] = useLoad(
    () =>
      new Promise((resolve) => {
        window.resolveRequests[id] = resolve;
      }),
    [id],
  );
  return (
    <>
      <button onClick={() => setId('second')}>Select second record</button>
      <output aria-label="Current record">{data || 'Loading'}</output>
    </>
  );
}
createRoot(document.getElementById('fixture')).render(<RequestFixture />);
