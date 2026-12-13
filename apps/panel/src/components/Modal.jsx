// Pop-up window with tabs (release plan v1.6). All tabs stay mounted so nothing typed is lost when switching.
import { createContext, useContext, useEffect, useState } from 'react';

const TabsContext = createContext({ active: null, setActive() {} });

export function TabbedModal({ title, names, onClose, children }) {
  const [active, setActive] = useState(names[0]);
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    const before = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = before;
    };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-black/60 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} className="my-6 w-full max-w-3xl rounded-lg border border-slate-300 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <h2 className="font-medium">{title}</h2>
          <button type="button" aria-label="Close" className="px-2 text-xl leading-none text-slate-500 hover:text-slate-800" onClick={onClose}>×</button>
        </div>
        {names.length > 1 && (
          <div role="tablist" className="flex gap-1 border-b border-slate-200 px-4 pt-2">
            {names.map((n) => (
              <button key={n} type="button" role="tab" aria-selected={n === active} onClick={() => setActive(n)}
                className={`rounded-t-md px-3 py-2 text-sm ${n === active ? 'border-b-2 border-[#4caf50] font-medium' : 'text-slate-500 hover:text-slate-800'}`}>
                {n}
              </button>
            ))}
          </div>
        )}
        <TabsContext.Provider value={{ active, setActive }}>
          <div className="p-4">{children}</div>
        </TabsContext.Provider>
      </div>
    </div>
  );
}

/** One tab's content. `grid` (default) lays fields out in two columns. Switches to itself when a field in it is invalid. */
export function Tab({ name, grid = true, children }) {
  const { active, setActive } = useContext(TabsContext);
  return (
    <div
      role="tabpanel"
      hidden={active !== name}
      className={active === name && grid ? 'grid gap-3 sm:grid-cols-2' : active === name ? 'block' : ''}
      onInvalidCapture={() => setActive(name)}
    >
      {children}
    </div>
  );
}

export const tabNamesForCampaign = (saved) => (saved ? ['Main', 'Settings', 'Flows', 'Postbacks', 'Facebook events'] : ['Main', 'Settings']);

/** The link to put on a landing page's button, as a snippet. */
export const offerLinkSnippet = (label = 'Get the offer') => `<a href="{offer}">${label}</a>`;

/** Buttons that belong to the form: shown only on the listed tabs (not on tabs that save by themselves, like Flows). */
export function FormFooter({ on, children }) {
  const { active } = useContext(TabsContext);
  return on.includes(active) ? <div className="flex items-end gap-2">{children}</div> : null;
}
