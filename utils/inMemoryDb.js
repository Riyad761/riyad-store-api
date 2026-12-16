/**
 * In-memory fallback store for Riyad Store API.
 * Used only when MongoDB is not configured/connected.
 * Starts EMPTY (no demo seed commands) — real commands arrive via upload.
 * Note: data resets on restart in this mode; set MONGODB_URI for persistence.
 */
class InMemoryStore {
  constructor() { this.items = []; this.counter = 0; }
  getAll() { return [...this.items]; }
  getById(id) {
    const numId = Number(id);
    return this.items.find((i) => i.id === numId) ||
      this.items.find((i) => i.name.toLowerCase() === String(id).toLowerCase()) || null;
  }
  findByNameAuthor(name, author) {
    return this.items.find((i) => i.name.toLowerCase() === String(name).toLowerCase() &&
      i.author.toLowerCase() === String(author || 'Anonymous').toLowerCase()) || null;
  }
  search(query = '', category = '', author = '', sort = 'newest') {
    let result = [...this.items];
    const q = (query || '').toLowerCase().trim();
    if (q) result = result.filter((item) =>
      String(item.id) === q || item.name.toLowerCase().includes(q) ||
      (item.description || '').toLowerCase().includes(q) ||
      item.category.toLowerCase().includes(q) || item.author.toLowerCase().includes(q) ||
      (item.aliases || []).some((a) => a.toLowerCase().includes(q)));
    if (category) result = result.filter((i) => i.category.toLowerCase() === category.toLowerCase());
    if (author) result = result.filter((i) => i.author.toLowerCase() === author.toLowerCase());
    return sortItems(result, sort);
  }
  add(data) {
    this.counter += 1;
    const now = new Date();
    const item = { id: this.counter, name: data.name, version: data.version || '1.0.0',
      author: data.author || 'Anonymous', category: data.category || 'General',
      role: Number.isFinite(Number(data.role)) ? Number(data.role) : 0,
      description: data.description || '', aliases: data.aliases || [],
      rawCode: data.rawCode || '', downloads: 0, views: 0, likes: 0,
      isFeatured: Boolean(data.isFeatured), createdAt: now, updatedAt: now };
    this.items.push(item);
    return item;
  }
  update(id, data) {
    const item = this.getById(id);
    if (!item) return null;
    for (const k of ['name','version','author','category','role','description','aliases','rawCode','isFeatured'])
      if (data[k] !== undefined) item[k] = k === 'isFeatured' ? Boolean(data[k]) : data[k];
    item.updatedAt = new Date();
    return item;
  }
  delete(id) {
    const idx = this.items.findIndex((i) => i.id === Number(id));
    if (idx === -1) return false;
    this.items.splice(idx, 1);
    return true;
  }
  bump(id, field) { const item = this.getById(id); if (!item) return null; item[field] = (item[field] || 0) + 1; return item; }
  like(id) { return this.bump(id, 'likes'); }
  incrementDownload(id) { return this.bump(id, 'downloads'); }
  incrementView(id) { return this.bump(id, 'views'); }
}
function sortItems(items, sort) {
  const by = {
    trending: (a,b) => b.downloads + b.likes*2 - (a.downloads + a.likes*2),
    popular: (a,b) => b.downloads - a.downloads,
    downloads: (a,b) => b.downloads - a.downloads,
    likes: (a,b) => b.likes - a.likes,
    views: (a,b) => (b.views||0) - (a.views||0),
    name: (a,b) => a.name.localeCompare(b.name),
    oldest: (a,b) => new Date(a.createdAt) - new Date(b.createdAt),
    featured: (a,b) => (b.isFeatured?1:0) - (a.isFeatured?1:0) || b.downloads - a.downloads,
    newest: (a,b) => new Date(b.createdAt) - new Date(a.createdAt),
  };
  return items.sort(by[sort] || by.newest);
}
module.exports = new InMemoryStore();
module.exports.sortItems = sortItems;
