/**
 * 方块盒子勋章
 *
 * 勋章是发给「方块盒子论坛账号」的，不是发给本机客户端的：同一账号在启动器、
 * 网页版、换电脑登录后看到的都是同一套。达成条件由服务端按账号数据判定，
 * 一旦点亮就永久保留（比如「方块富翁」点亮后再把方块花掉，勋章也不会收回）。
 *
 * 判定方式：读接口时顺手结算一遍（幂等），满足条件但还没落库的写进 user_medals，
 * 客户端第一次拉取时就能看到「新获得」的勋章。
 */
import { db, now, transaction } from '../db.js';
import { countFollowers } from './social.js';

// 老库补「达成条件」列：schema 的 CREATE TABLE IF NOT EXISTS 不会给已有表加列。
try {
  const columns = db.prepare('PRAGMA table_info(user_game_achievements)').all();
  if (columns.length > 0 && !columns.some((item) => item.name === 'condition')) {
    db.exec("ALTER TABLE user_game_achievements ADD COLUMN condition TEXT NOT NULL DEFAULT ''");
  }
} catch {
  /* 表还没建好时忽略，下一次启动会补上 */
}

/** 全部勋章定义。顺序就是勋章墙上的展示顺序，从易到难排。 */
export const MEDAL_DEFINITIONS = [
  {
    id: 'newcomer',
    name: '方块新芽',
    description: '注册方块盒子账号，成为社区的一员。',
    condition: '注册方块盒子账号',
    rarity: 'common',
    target: 1,
  },
  {
    id: 'quiz',
    name: '入站学士',
    description: '通过入站答题，证明你熟悉社区规则和玩法。',
    condition: '通过入站答题',
    rarity: 'common',
    target: 1,
  },
  {
    id: 'first_thread',
    name: '第一块砖',
    description: '在社区发布第一个主题，和大家打个招呼。',
    condition: '发布 1 个主题',
    rarity: 'common',
    target: 1,
  },
  {
    id: 'helper',
    name: '热心回响',
    description: '累计发言 50 次，成为社区里常见的热心面孔。',
    condition: '累计发言 50 次',
    rarity: 'rare',
    target: 50,
  },
  {
    id: 'checkin7',
    name: '七日之火',
    description: '连续签到 7 天，让方块每天都亮着。',
    condition: '连续签到 7 天',
    rarity: 'rare',
    target: 7,
    unit: '天',
  },
  {
    id: 'creator',
    name: '方块造物主',
    description: '发布过插件、投影或教程作品，给社区添砖加瓦。',
    condition: '发布 1 个作品',
    rarity: 'epic',
    target: 1,
  },
  {
    id: 'rich',
    name: '方块富翁',
    description: '攒下 1000 个方块，在社区里小有积蓄。',
    condition: '持有 1000 方块',
    rarity: 'rare',
    target: 1000,
    unit: '块',
  },
  {
    id: 'popular',
    name: '人气之星',
    description: '收获 10 位粉丝，发的内容总有人在等。',
    condition: '收获 10 位粉丝',
    rarity: 'epic',
    target: 10,
    unit: '位',
  },
  {
    id: 'bug_hunter',
    name: '寻虫高手',
    description: '提交的反馈被确认处理，帮方块盒子变得更稳。',
    condition: '反馈被处理 1 条',
    rarity: 'rare',
    target: 1,
  },
  {
    id: 'veteran',
    name: '一周年',
    description: '注册满 365 天，和方块盒子一起走过一年。',
    condition: '注册满 365 天',
    rarity: 'legendary',
    target: 365,
    unit: '天',
  },
  {
    id: 'quiz100',
    name: '满腹经纶',
    description: '入站答题拿到满分，社区规则和玩法都难不倒你。',
    condition: '入站答题拿到满分',
    rarity: 'epic',
    target: 100,
    unit: '分',
  },
  {
    id: 'fixer10',
    name: '社区医生',
    description: '10 条反馈被确认处理，帮方块盒子治好了不少小毛病。',
    condition: '反馈被处理 10 条',
    rarity: 'epic',
    target: 10,
    unit: '条',
  },
  {
    id: 'boards8',
    name: '走遍社区',
    description: '在 8 个不同板块发过主题，社区每个角落都留下过脚印。',
    condition: '在 8 个板块发过主题',
    rarity: 'epic',
    target: 8,
    unit: '个',
  },
  {
    id: 'streak30',
    name: '月度全勤',
    description: '连续签到 30 天，一个月的方块一天都没落下。',
    condition: '连续签到 30 天',
    rarity: 'legendary',
    target: 30,
    unit: '天',
  },
  {
    id: 'creator5',
    name: '作品等身',
    description: '发布 5 个插件、投影或教程作品，是社区里名副其实的创作者。',
    condition: '发布 5 个作品',
    rarity: 'legendary',
    target: 5,
    unit: '个',
  },
  {
    id: 'followers100',
    name: '百人拥趸',
    description: '收获 100 位粉丝，每次发帖都有一群人在等。',
    condition: '收获 100 位粉丝',
    rarity: 'legendary',
    target: 100,
    unit: '位',
  },
  {
    id: 'answers10',
    name: '解惑宗师',
    description: '有奖问答里被采纳 10 次，你的回答总能帮人解决问题。',
    condition: '回答被采纳 10 次',
    rarity: 'legendary',
    target: 10,
    unit: '次',
  },
  {
    id: 'likes500',
    name: '共鸣者',
    description: '累计收获 500 个赞，你说的话总有人认同。',
    condition: '累计收获 500 个赞',
    rarity: 'mythic',
    target: 500,
    unit: '个',
  },
  {
    id: 'downloads10000',
    name: '万千下载',
    description: '作品累计被下载 10000 次，你的创作走进了很多人的世界。',
    condition: '作品累计下载 10000 次',
    rarity: 'mythic',
    target: 10000,
    unit: '次',
  },
  {
    id: 'rich10000',
    name: '万贯家财',
    description: '方块余额达到 10000，是社区里数一数二的大户。',
    condition: '持有 10000 方块',
    rarity: 'mythic',
    target: 10000,
    unit: '块',
  },
  // ── 会员勋章：买过一次就永久点亮，会员到期也不会收回 ──
  {
    id: 'member_supporter',
    name: '支持者',
    description: '为方块盒子出了一份力，支持者身份永久保留。',
    condition: '购买支持者',
    rarity: 'rare',
    target: 1,
  },
  {
    id: 'member_trial',
    name: '会员体验',
    description: '开通过体验会员，先尝了尝会员的滋味。',
    condition: '开通体验会员',
    rarity: 'rare',
    target: 1,
  },
  {
    id: 'member_standard',
    name: '标准会员',
    description: '开通过标准会员，是方块盒子长期的同行伙伴。',
    condition: '开通标准会员',
    rarity: 'epic',
    target: 1,
  },
];

const BY_ID = new Map(MEDAL_DEFINITIONS.map((item) => [item.id, item]));

/** 一次查出判定勋章要用的账号数据（避免一条勋章查一次库） */
function loadMetrics(userId) {
  const row = db
    .prepare(
      `SELECT id, thread_count, post_count, points, quiz_passed_at, quiz_best_score, created_at,
              supporter_at, member_tier
         FROM users WHERE id = ?`,
    )
    .get(userId);
  if (!row) return null;

  const bestStreak = Number(
    db
      .prepare('SELECT MAX(streak_day) AS n FROM point_checkins WHERE user_id = ?')
      .get(userId)?.n || 0,
  );
  const works = Number(
    db
      .prepare(
        `SELECT COUNT(*) AS n
           FROM threads t
          WHERE t.author_id = ? AND t.deleted = 0
            AND (EXISTS (SELECT 1 FROM thread_plugins p WHERE p.thread_id = t.id)
              OR EXISTS (SELECT 1 FROM thread_schematics s WHERE s.thread_id = t.id)
              OR EXISTS (SELECT 1 FROM thread_tutorials u WHERE u.thread_id = t.id))`,
      )
      .get(userId)?.n || 0,
  );
  const resolvedFeedback = Number(
    db
      .prepare("SELECT COUNT(*) AS n FROM feedbacks WHERE user_id = ? AND status = 'resolved'")
      .get(userId)?.n || 0,
  );
  // 自己的插件 / 投影作品以及教程资料被下载的总次数
  const totalDownloads = Number(
    db
      .prepare(
        `SELECT
           (SELECT COALESCE(SUM(p.downloads), 0)
              FROM thread_plugins p JOIN threads t ON t.id = p.thread_id
             WHERE t.author_id = ? AND t.deleted = 0)
         + (SELECT COALESCE(SUM(f.downloads), 0)
              FROM thread_schematic_files f JOIN threads t ON t.id = f.thread_id
             WHERE t.author_id = ? AND t.deleted = 0)
         + (SELECT COALESCE(SUM(a.downloads), 0)
              FROM thread_attachments a JOIN threads t ON t.id = a.thread_id
             WHERE t.author_id = ? AND t.deleted = 0) AS n`,
      )
      .get(userId, userId, userId)?.n || 0,
  );
  // 有奖问答里被采纳的次数
  const acceptedAnswers = Number(
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM thread_questions WHERE winner_user_id = ? AND status = 'settled'",
      )
      .get(userId)?.n || 0,
  );
  // 收到的赞：楼层 + 教程 / 帖子评论
  const receivedLikes = Number(
    db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM post_likes pl JOIN posts p ON p.id = pl.post_id
             WHERE p.author_id = ? AND p.deleted = 0)
         + (SELECT COUNT(*) FROM comment_likes cl JOIN thread_comments c ON c.id = cl.comment_id
             WHERE c.author_id = ? AND c.deleted = 0) AS n`,
      )
      .get(userId, userId)?.n || 0,
  );
  // 发过主题的板块数量
  const boardsPosted = Number(
    db
      .prepare(
        'SELECT COUNT(DISTINCT board_id) AS n FROM threads WHERE author_id = ? AND deleted = 0',
      )
      .get(userId)?.n || 0,
  );
  const accountAgeDays = Math.max(
    0,
    Math.floor((now() - Number(row.created_at || 0)) / 86400),
  );
  const followers = countFollowers(userId);
  // 买过的会员档位：勋章永久保留，所以看「买过」而不是「现在还在不在期」
  const memberTiers = new Set(
    db
      .prepare(
        "SELECT DISTINCT package_id FROM point_orders WHERE user_id = ? AND product_kind = 'member' AND status = 'paid'",
      )
      .all(userId)
      .map((item) => String(item.package_id || '')),
  );

  return {
    newcomer: 1,
    quiz: Number(row.quiz_passed_at) > 0 ? 1 : 0,
    first_thread: Number(row.thread_count) || 0,
    helper: Number(row.post_count) || 0,
    checkin7: bestStreak,
    creator: works,
    rich: Number(row.points) || 0,
    popular: followers,
    bug_hunter: resolvedFeedback,
    veteran: accountAgeDays,
    quiz100: Math.max(0, Number(row.quiz_best_score) || 0),
    fixer10: resolvedFeedback,
    boards8: boardsPosted,
    streak30: bestStreak,
    creator5: works,
    followers100: followers,
    answers10: acceptedAnswers,
    likes500: receivedLikes,
    downloads10000: totalDownloads,
    rich10000: Number(row.points) || 0,
    // 会员勋章：支持者看 supporter_at，两个会员档位看历史购买记录
    member_supporter: Number(row.supporter_at) > 0 ? 1 : 0,
    member_trial: memberTiers.has('trial') ? 1 : 0,
    member_standard: memberTiers.has('standard') ? 1 : 0,
  };
}

/** 账号当前已经落库的勋章：medal_id -> awarded_at */
function loadAwarded(userId) {
  const rows = db
    .prepare('SELECT medal_id, awarded_at FROM user_medals WHERE user_id = ?')
    .all(userId);
  const map = new Map();
  for (const row of rows) map.set(String(row.medal_id), Number(row.awarded_at) || 0);
  return map;
}

/** 账号已经同步上来的游戏内成就（新→旧） */
function listGameAchievements(userId, limit = 300) {
  return db
    .prepare(
      `SELECT achievement_id, title, condition, world, earned_at, recorded_at
         FROM user_game_achievements
        WHERE user_id = ?
        ORDER BY earned_at DESC, achievement_id ASC
        LIMIT ?`,
    )
    .all(userId, Math.max(1, Math.min(500, Number(limit) || 300)))
    .map((row) => ({
      id: row.achievement_id,
      title: row.title || row.achievement_id,
      condition: row.condition || '',
      world: row.world || '',
      earned_at: Number(row.earned_at) || 0,
      recorded_at: Number(row.recorded_at) || 0,
    }));
}

/**
 * 结算某个账号的勋章并返回勋章墙数据。
 *
 * @param {number} userId 账号 id
 * @param {object} [options]
 * @param {boolean} [options.onlyEarned] 公开主页只返回已点亮的勋章
 * @param {boolean} [options.announce]   是否返回这次新点亮的勋章（只给本人看）
 */
export function evaluateMedals(userId, { onlyEarned = false, announce = false } = {}) {
  const metrics = loadMetrics(userId);
  if (!metrics) return null;

  const awarded = loadAwarded(userId);
  const fresh = [];
  const missing = [];

  const awardAt = now();
  for (const def of MEDAL_DEFINITIONS) {
    if (awarded.has(def.id)) continue;
    if (Number(metrics[def.id] || 0) >= def.target) missing.push(def.id);
  }

  // 只在新点亮时开事务：绝大多数读取没有写入，不必抢写锁
  if (missing.length > 0) {
    transaction(() => {
      const insert = db.prepare(
        'INSERT OR IGNORE INTO user_medals (user_id, medal_id, awarded_at) VALUES (?, ?, ?)',
      );
      for (const id of missing) {
        const result = insert.run(userId, id, awardAt);
        if (Number(result.changes) > 0) {
          awarded.set(id, awardAt);
          fresh.push(id);
        }
      }
    });
  }

  const list = MEDAL_DEFINITIONS.map((def) => {
    const current = Math.max(0, Number(metrics[def.id] || 0));
    const awardedAt = awarded.get(def.id) || 0;
    return {
      id: def.id,
      name: def.name,
      description: def.description,
      condition: def.condition,
      rarity: def.rarity,
      target: def.target,
      unit: def.unit || '',
      current,
      percent: Math.min(100, Math.round((Math.min(current, def.target) / def.target) * 100)),
      earned: awardedAt > 0,
      awarded_at: awardedAt,
    };
  });

  const medals = onlyEarned ? list.filter((item) => item.earned) : list;
  const gameAchievements = listGameAchievements(userId);
  const gameTotal = Number(
    db
      .prepare('SELECT COUNT(*) AS n FROM user_game_achievements WHERE user_id = ?')
      .get(userId).n,
  );

  return {
    user_id: userId,
    total: MEDAL_DEFINITIONS.length,
    earned_count: list.filter((item) => item.earned).length,
    medals,
    game_achievements: gameAchievements,
    game_total: gameTotal,
    new_medals: announce
      ? fresh.map((id) => {
          const def = BY_ID.get(id);
          return { id, name: def ? def.name : id };
        })
      : [],
  };
}
