import { useLang } from '../i18n.jsx';
import { WasteChip } from './shared.jsx';

export function TruckWasteTypes({ types, dark = false }) {
  const { t: tr } = useLang();
  if (!types?.length) {
    return (
      <span style={{ fontSize: 10.5, color: dark ? '#A7B3AD' : '#737A75', fontWeight: 500 }}>
        {tr('分類未提供')}
      </span>
    );
  }
  return types.map((type) => <WasteChip key={type} type={type} dark={dark}/>);
}
