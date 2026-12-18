/**
 * Store Controller for Riyad Store API.
 * Consistent shape: { success, message, data, meta }.
 * MongoDB when connected, in-memory fallback otherwise.
 */
const mongoose = require('mongoose');
const StoreItem = require('../models/StoreItem');
const mem = require('../utils/inMemoryDb');
const { sortItems } = require('../utils/inMemoryDb');
const { successResponse, errorResponse } = require('../utils/responseHandler');
const compareVersions = require('../utils/versionCompare');
const { parseCommandMetadata, isValidJs } = require('../utils/parseCommand');

const isMongo = () => mongoose.connection.readyState === 1;
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function pub(item, withCode = false) {
  if (!item) return null;
  const o = item.toObject ? item.toObject() : { ...item };
  delete o._id; delete o.__v;
  o.views = o.views || 0;
  o.installs = o.downloads || 0;
  if (!withCode) delete o.rawCode;
  return o;
}

async function allItems() {
  if (isMongo()) return StoreItem.find({}).lean();
  return mem.getAll();
}

async function findItem(idOrName) {
  if (isMongo()) {
    const num = Number(idOrName);
    if (Number.isInteger(num) && String(num) === String(Number(idOrName))) {
      const byId = await StoreItem.findOne({ id: num });
      if (byId) return byId;
    }
    return StoreItem.findOne({ name: new RegExp(`^${esc(idOrName)}$`, 'i') });
  }
  return mem.getById(idOrName);
}

async function bump(item, field) {
  if (isMongo() && item._id) {
    const updated = await StoreItem.findByIdAndUpdate(item._id, { $inc: { [field]: 1 } }, { new: true });
    return updated || item;
  }
  return mem.bump(item.id, field) || item;
}

function filterSort(items, { q = '', category = '', author = '', sort = 'newest' }) {
  let r = [...items];
  const query = String(q).toLowerCase().trim();
  if (query) r = r.filter((i) =>
    String(i.id) === query || i.name.toLowerCase().includes(query) ||
    (i.description || '').toLowerCase().includes(query) ||
    i.category.toLowerCase().includes(query) || i.author.toLowerCase().includes(query) ||
    (i.aliases || []).some((a) => a.toLowerCase().includes(query)));
  if (category) r = r.filter((i) => i.category.toLowerCase() === String(category).toLowerCase());
  if (author) r = r.filter((i) => i.author.toLowerCase() === String(author).toLowerCase());
  return sortItems(r, sort);
}

exports.getList = async (req, res, next) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const items = filterSort(await allItems(), req.query);
    const total = items.length;
    const pageItems = items.slice((page - 1) * limit, page * limit).map((i) => pub(i));
    return successResponse(res, 200, 'Store commands retrieved successfully', pageItems,
      { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) });
  } catch (e) { next(e); }
};

exports.search = async (req, res, next) => {
  try {
    const items = filterSort(await allItems(), { ...req.query, sort: req.query.sort || 'popular' });
    const limit = Math.min(500, parseInt(req.query.limit, 10) || 100);
    return successResponse(res, 200, `Search results for "${req.query.q || ''}"`,
      items.slice(0, limit).map((i) => pub(i)), { total: items.length });
  } catch (e) { next(e); }
};

exports.getInfo = async (req, res, next) => {
  try {
    let item = await findItem(req.params.id);
    if (!item) return errorResponse(res, 404, `Command "${req.params.id}" not found.`);
    item = await bump(item, 'views');
    return successResponse(res, 200, 'Command information retrieved', pub(item, true));
  } catch (e) { next(e); }
};

exports.getRawCode = async (req, res, next) => {
  try {
    const item = await findItem(req.params.id);
    if (!item) return res.status(404).type('text/plain').send(`// Error: Command "${req.params.id}" not found on Riyad Store`);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(item.rawCode);
  } catch (e) { next(e); }
};

exports.downloadFile = async (req, res, next) => {
  try {
    const item = await findItem(req.params.id);
    if (!item) return errorResponse(res, 404, `Command "${req.params.id}" not found.`);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${item.name}.js"`);
    return res.status(200).send(item.rawCode);
  } catch (e) { next(e); }
};

exports.upload = async (req, res, next) => {
  try {
    const rawCode = req.body.rawCode || req.body.code;
    if (!rawCode || typeof rawCode !== 'string')
      return errorResponse(res, 400, 'rawCode (JavaScript code) is required');
    const syntax = isValidJs(rawCode);
    if (!syntax.valid) return errorResponse(res, 400, `Invalid JavaScript: ${syntax.error}`);

    const meta = parseCommandMetadata(rawCode);
    const name = (req.body.name || meta.name || '').trim();
    if (!name) return errorResponse(res, 400, 'Could not read command name from code config; provide name.');
    const data = {
      name,
      version: req.body.version || meta.version || '1.0.0',
      author: req.body.author || meta.author || 'Anonymous',
      category: req.body.category || meta.category || 'General',
      role: req.body.role !== undefined ? Number(req.body.role) : (meta.role ?? 0),
      description: req.body.description || meta.description || '',
      aliases: (Array.isArray(req.body.aliases) && req.body.aliases.length ? req.body.aliases : meta.aliases) || [],
      rawCode,
      isFeatured: Boolean(req.body.isFeatured),
    };

    // Duplicate: same name + author => update in place (version must not go backwards)
    let existing = null;
    if (isMongo()) {
      existing = await StoreItem.findOne({
        name: new RegExp(`^${esc(data.name)}$`, 'i'),
        author: new RegExp(`^${esc(data.author)}$`, 'i'),
      });
    } else {
      existing = mem.findByNameAuthor(data.name, data.author);
    }

    if (existing) {
      if (compareVersions(existing.version || '1.0.0', data.version) < 0)
        return errorResponse(res, 409, `Uploaded version ${data.version} is older than current ${existing.version}.`);
      let updated;
      if (isMongo()) { Object.assign(existing, data); updated = await existing.save(); }
      else updated = mem.update(existing.id, data);
      return successResponse(res, 200, 'Command updated on Riyad Store', pub(updated, true));
    }

    let created;
    if (isMongo()) created = await StoreItem.create(data);
    else created = mem.add(data);
    return successResponse(res, 201, 'Command published to Riyad Store', pub(created, true));
  } catch (e) { next(e); }
};

exports.update = async (req, res, next) => {
  try {
    const item = await findItem(req.params.id);
    if (!item) return errorResponse(res, 404, `Command "${req.params.id}" not found to update.`);
    const rawCode = req.body.rawCode || req.body.code;
    if (rawCode !== undefined) {
      const syntax = isValidJs(rawCode);
      if (!syntax.valid) return errorResponse(res, 400, `Invalid JavaScript: ${syntax.error}`);
    }
    const data = {};
    for (const k of ['name', 'version', 'author', 'category', 'description', 'isFeatured'])
      if (req.body[k] !== undefined) data[k] = k === 'isFeatured' ? Boolean(req.body[k]) : req.body[k];
    if (rawCode !== undefined) data.rawCode = rawCode;
    let updated;
    if (isMongo()) { Object.assign(item, data); updated = await item.save(); }
    else updated = mem.update(item.id, data);
    return successResponse(res, 200, 'Command updated successfully', pub(updated, true));
  } catch (e) { next(e); }
};

exports.delete = async (req, res, next) => {
  try {
    const item = await findItem(req.params.id);
    if (!item) return errorResponse(res, 404, `Command "${req.params.id}" not found for deletion.`);
    if (isMongo()) await StoreItem.findByIdAndDelete(item._id);
    else mem.delete(item.id);
    return successResponse(res, 200, `Command "${item.name}" deleted successfully.`, { id: item.id });
  } catch (e) { next(e); }
};

exports.getFeatured = async (req, res, next) => {
  try {
    const items = filterSort(await allItems(), { sort: 'featured' }).filter((i) => i.isFeatured).slice(0, 10);
    return successResponse(res, 200, 'Featured commands retrieved', items.map((i) => pub(i)), { total: items.length });
  } catch (e) { next(e); }
};

exports.getTrending = async (req, res, next) => {
  try {
    const limit = Math.min(100, parseInt(req.query.limit, 10) || 10);
    const items = filterSort(await allItems(), { sort: 'trending' }).slice(0, limit);
    return successResponse(res, 200, 'Trending commands retrieved', items.map((i) => pub(i)), { total: items.length });
  } catch (e) { next(e); }
};

exports.getCategories = async (req, res, next) => {
  try {
    const counts = {};
    for (const i of await allItems()) counts[i.category] = (counts[i.category] || 0) + 1;
    const data = Object.entries(counts).map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count);
    return successResponse(res, 200, 'Categories retrieved', data, { total: data.length });
  } catch (e) { next(e); }
};

exports.getStats = async (req, res, next) => {
  try {
    const items = await allItems();
    const data = {
      total: items.length,
      installs: items.reduce((s, i) => s + (i.downloads || 0), 0),
      downloads: items.reduce((s, i) => s + (i.downloads || 0), 0),
      views: items.reduce((s, i) => s + (i.views || 0), 0),
      likes: items.reduce((s, i) => s + (i.likes || 0), 0),
      authors: new Set(items.map((i) => i.author)).size,
      categories: new Set(items.map((i) => i.category)).size,
    };
    return successResponse(res, 200, 'Store stats retrieved', data);
  } catch (e) { next(e); }
};

exports.getLeaderboard = async (req, res, next) => {
  try {
    const byAuthor = {};
    for (const i of await allItems()) {
      byAuthor[i.author] = byAuthor[i.author] || { author: i.author, commands: 0, installs: 0, likes: 0 };
      byAuthor[i.author].commands += 1;
      byAuthor[i.author].installs += i.downloads || 0;
      byAuthor[i.author].likes += i.likes || 0;
    }
    const data = Object.values(byAuthor)
      .sort((a, b) => b.installs - a.installs || b.commands - a.commands)
      .slice(0, parseInt(req.query.limit, 10) || 10);
    return successResponse(res, 200, 'Leaderboard retrieved', data, { total: data.length });
  } catch (e) { next(e); }
};

async function countAction(req, res, next, field, label) {
  try {
    let item = await findItem(req.params.id);
    if (!item) return errorResponse(res, 404, `Command "${req.params.id}" not found.`);
    item = await bump(item, field);
    const o = pub(item);
    return successResponse(res, 200, label, { id: o.id, name: o.name, likes: o.likes, downloads: o.downloads, installs: o.installs, views: o.views });
  } catch (e) { next(e); }
}

exports.like = (req, res, next) => countAction(req, res, next, 'likes', 'Command liked successfully');
exports.download = (req, res, next) => countAction(req, res, next, 'downloads', 'Download counted');
exports.install = (req, res, next) => countAction(req, res, next, 'downloads', 'Install counted');
