export function byId(id, root = document) {
  return root.getElementById(id);
}

export function setText(node, value) {
  if (node) node.textContent = value == null ? '' : String(value);
  return node;
}

export function reconcileByKey(parent, items, keyOf, render) {
  const existing = new Map([...parent.children].map(node => [node.dataset.key, node]));
  for (const item of items) {
    const key = String(keyOf(item));
    const node = render(item, existing.get(key) || null);
    node.dataset.key = key;
    parent.appendChild(node);
    existing.delete(key);
  }
  for (const stale of existing.values()) stale.remove();
}
