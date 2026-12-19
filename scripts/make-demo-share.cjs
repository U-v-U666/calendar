#!/usr/bin/env node
'use strict';
// 生成「带演示数据的分享版」：
//   node scripts/make-demo-share.cjs [--date=YYYY-MM-DD] [--no-zip]
// 输出：release/Calender-演示版/ 以及 release/Calender-演示版.zip
// 只读取 release/Calender 的程序文件，不读取、不复制、不修改 release/Calender/data（实际数据）。
// 演示数据全部由本脚本新建，日期围绕 --date 指定的日期（默认今天）编排。

const fs = require('node:fs/promises');
const fssync = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const sourceDir = path.join(root, 'release', 'Calender');
const outDir = path.join(root, 'release', 'Calender-演示版');
const zipPath = path.join(root, 'release', 'Calender-演示版.zip');
const SHARE_ROOT_NAME = 'Calender-演示版';

const argv = process.argv.slice(2);
const noZip = argv.includes('--no-zip');
const dateArg = (argv.find(item => item.startsWith('--date=')) || '').split('=')[1] || localDateKey(new Date());
if (!/^\d{4}-\d{2}-\d{2}$/.test(dateArg)) throw new Error('日期格式应为 YYYY-MM-DD');
const anchorCheck = new Date(`${dateArg}T00:00:00Z`);
if (!Number.isFinite(anchorCheck.getTime()) || anchorCheck.toISOString().slice(0, 10) !== dateArg) throw new Error('无效日期');

const { convertCourses } = require('../app/nju-courses.cjs');
const lunar = require('../app/lunar.js');
const { EventStore } = require('../app/event-store.cjs');
const { TaskStore } = require('../app/store.cjs');

// ---------- 日期工具 ----------
function localDateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
function dayDate(key) {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}
function addDays(key, offset) {
  const date = dayDate(key);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}
function weekday(key) {
  const day = dayDate(key).getUTCDay();
  return day === 0 ? 7 : day;
}
function mondayOnOrAfter(key) {
  return addDays(key, (8 - weekday(key)) % 7);
}
function localIso(key, time) {
  return `${key}T${time}:00+08:00`;
}

const ANCHOR = dateArg;
const Y = Number(ANCHOR.slice(0, 4));
const d = offset => addDays(ANCHOR, offset);

function festivalDate(year, name) {
  for (let date = `${year}-01-01`; date <= `${year}-12-31`; date = addDays(date, 1)) {
    if (lunar.getLabels(date).some(label => label.text === name)) return date;
  }
  throw new Error(`找不到 ${year} 年的节日：${name}`);
}

const chuxi = festivalDate(Y, '除夕');
const chunjie = festivalDate(Y, '春节');
const laba = festivalDate(Y, '腊八');
const qingming = festivalDate(Y, '清明');
const duanwu = festivalDate(Y, '端午');
const zhongqiu = festivalDate(Y, '中秋');
const chongyang = festivalDate(Y, '重阳');
const dongzhi = festivalDate(Y, '冬至');
const guoqing = `${Y}-10-01`;

// ---------- 日程种类 ----------
const eventCategories = [
  { id: 'personal', name: '个人', color: '#39999d' },
  { id: 'course', name: '课程', color: '#5387c4' },
  { id: 'work', name: '工作', color: '#9271c2' },
  { id: 'sport', name: '运动', color: '#519c72' },
  { id: 'activity', name: '活动', color: '#d78141' },
  { id: 'club', name: '社团', color: '#d9647a' },
];

// ---------- 日程 ----------
const events = [];
let courseEventCount = 0;
let stampIndex = 0;
const stampBase = Date.parse(localIso(d(-60), '08:00'));
function nextStamp() {
  return new Date(stampBase + stampIndex++ * 1000).toISOString();
}

function addEvent(date, title, opts = {}) {
  const allDay = opts.allDay === true;
  const createdAt = nextStamp();
  const event = {
    id: randomUUID(),
    title,
    categoryId: opts.cat || 'personal',
    ...(opts.color ? { color: opts.color } : {}),
    location: opts.loc || '',
    notes: opts.notes || '',
    allDay,
    startTime: allDay ? null : opts.start,
    endTime: allDay ? null : opts.end,
    important: opts.imp === true,
    createdAt,
    updatedAt: createdAt,
  };
  if (!allDay && (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(event.startTime || '') || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(event.endTime || ''))) {
    throw new Error(`日程时间无效：${date} ${title}`);
  }
  events.push({ date, event });
}

function weeksRange(from, to, total = 16) {
  return Array.from({ length: total }, (_, index) => (index + 1 >= from && index + 1 <= to ? '1' : '0')).join('');
}
function oddWeeks(total = 16) {
  return Array.from({ length: total }, (_, index) => (index % 2 === 0 ? '1' : '0')).join('');
}

function courseRow(title, code, teacher, klass, classId, day, first, last, weeks, room) {
  return {
    KCM: title, KSJC: String(first), JSJC: String(last), SKXQ: String(day), SKZC: weeks,
    JSHS: teacher, JXBMC: klass, JXBID: classId, KCDM: code,
    XXXXQDM_DISPLAY: '仙林校区', JASMC: room,
  };
}

function addCourses(semesterId, startDate, rows) {
  const { events: occurrences } = convertCourses({ rows, semesterId, startDate });
  for (const item of occurrences) {
    const createdAt = nextStamp();
    events.push({
      date: item.date,
      event: {
        id: randomUUID(),
        title: item.title,
        categoryId: 'course',
        location: item.location,
        notes: item.notes,
        allDay: item.allDay,
        startTime: item.startTime,
        endTime: item.endTime,
        important: item.important,
        origin: item.origin,
        createdAt,
        updatedAt: createdAt,
      },
    });
    courseEventCount++;
  }
}

// 2025-2026 学年第二学期（春季）：3 月 2 日第一教学周
const springStart = mondayOnOrAfter(`${Y}-03-01`);
addCourses(`${Y - 1}-${Y}-2`, springStart, [
  courseRow('高等数学（下）', 'MATH1003', '陈立群', '理科试验班2501', 'MATH1003-01', 1, 1, 2, weeksRange(1, 16), '逸夫楼 B-301'),
  courseRow('高等数学（下）', 'MATH1003', '陈立群', '理科试验班2501', 'MATH1003-01', 3, 1, 2, weeksRange(1, 16), '逸夫楼 B-301'),
  courseRow('大学英语（二）', 'ENGL1002', '林晓', '理科试验班2501', 'ENGL1002-03', 1, 5, 6, weeksRange(1, 16), '外语楼 305'),
  courseRow('大学英语（二）', 'ENGL1002', '林晓', '理科试验班2501', 'ENGL1002-03', 4, 3, 4, weeksRange(1, 16), '外语楼 305'),
  courseRow('程序设计基础', 'CS1001', '刘洋', '计算机类2502', 'CS1001-01', 2, 3, 4, weeksRange(1, 16), '计算机楼 402'),
  courseRow('程序设计基础实验', 'CS1001', '刘洋', '计算机类2502', 'CS1001-01', 3, 5, 6, weeksRange(2, 16), '计算机楼 实验中心 3'),
  courseRow('离散数学', 'CS1003', '周敏', '计算机类2502', 'CS1003-01', 2, 7, 8, weeksRange(1, 16), '教学楼 A-305'),
  courseRow('大学物理（下）', 'PHYS1002', '王海涛', '理科试验班2501', 'PHYS1002-01', 4, 7, 8, weeksRange(1, 16), '基础实验楼 204'),
  courseRow('中国近现代史纲要', 'HIST1001', '赵宁', '理科试验班2501', 'HIST1001-01', 5, 1, 2, weeksRange(1, 16), '教学楼 C-201'),
  courseRow('体育（羽毛球）', 'PE1001', '张强', '羽毛球初级班', 'PE1001-05', 5, 7, 8, weeksRange(1, 16), '体育馆 一层'),
]);

// 2026-2027 学年第一学期（秋季）：9 月 7 日第一教学周
const fallStart = mondayOnOrAfter(`${Y}-09-01`);
addCourses(`${Y}-${Y + 1}-1`, fallStart, [
  courseRow('高等数学（上）', 'MATH1001', '陈立群', '理科试验班2501', 'MATH1001-01', 1, 1, 2, weeksRange(1, 16), '逸夫楼 B-301'),
  courseRow('高等数学（上）', 'MATH1001', '陈立群', '理科试验班2501', 'MATH1001-01', 4, 1, 2, weeksRange(1, 16), '逸夫楼 B-301'),
  courseRow('大学英语（一）', 'ENGL1001', '林晓', '理科试验班2501', 'ENGL1001-03', 1, 5, 6, weeksRange(1, 16), '外语楼 305'),
  courseRow('大学英语（一）', 'ENGL1001', '林晓', '理科试验班2501', 'ENGL1001-03', 5, 1, 2, weeksRange(1, 16), '外语楼 305'),
  courseRow('数据结构', 'CS1002', '刘洋', '计算机类2502', 'CS1002-01', 2, 3, 4, weeksRange(1, 16), '计算机楼 402'),
  courseRow('数据结构', 'CS1002', '刘洋', '计算机类2502', 'CS1002-01', 4, 5, 6, weeksRange(1, 16), '计算机楼 402'),
  courseRow('线性代数', 'MATH1002', '周敏', '理科试验班2501', 'MATH1002-01', 3, 3, 4, weeksRange(1, 16), '教学楼 A-305'),
  courseRow('大学物理（上）', 'PHYS1001', '王海涛', '理科试验班2501', 'PHYS1001-01', 2, 7, 8, weeksRange(1, 16), '基础实验楼 204'),
  courseRow('程序设计实验', 'CS1001', '刘洋', '计算机类2502', 'CS1001-02', 3, 5, 6, weeksRange(2, 16), '计算机楼 实验中心 3'),
  courseRow('体育（羽毛球）', 'PE1001', '张强', '羽毛球初级班', 'PE1001-05', 5, 7, 8, weeksRange(1, 16), '体育馆 一层'),
  courseRow('形势与政策', 'POLI1001', '赵宁', '理科试验班2501', 'POLI1001-01', 3, 9, 10, oddWeeks(16), '教学楼 C-201'),
]);

// ---------- 个人日程（固定节日与学期内安排） ----------
addEvent(`${Y}-01-01`, '元旦 · 新年计划', {
  allDay: true, cat: 'personal', notes: '新的一年：坚持运动、读完 12 本书、认真学好每一门课。',
});
addEvent(`${Y}-01-05`, '期末复习 · 大学物理', { start: '09:00', end: '11:30', cat: 'personal', loc: '图书馆 3 楼' });
addEvent(`${Y}-01-06`, '期末复习 · 高等数学', { start: '09:00', end: '11:30', cat: 'personal', loc: '图书馆 3 楼' });
addEvent(`${Y}-01-07`, '期末复习 · 线性代数', { start: '14:00', end: '16:30', cat: 'personal', loc: '图书馆 4 楼' });
addEvent(`${Y}-01-08`, '期末复习 · 大学英语', { start: '09:00', end: '11:30', cat: 'personal', loc: '图书馆 3 楼' });
addEvent(`${Y}-01-12`, '寒假开始', { allDay: true, cat: 'personal', notes: '收拾行李，准备回家。' });
addEvent(laba, '腊八 · 煮腊八粥', { allDay: true, cat: 'personal', notes: '泡好红豆、莲子和糯米，晚上一起煮粥。' });
addEvent(`${Y}-02-14`, '电影之夜', { start: '18:30', end: '20:30', cat: 'personal', loc: '万达影城', notes: '提前十分钟取票。' });
addEvent(chuxi, '除夕 · 年夜饭', {
  allDay: true, cat: 'personal', imp: true, notes: '和家人一起包饺子、看春晚。',
});
addEvent(chunjie, '春节 · 拜年', {
  allDay: true, cat: 'personal', imp: true, notes: '走亲访友，给长辈拜年。',
});
addEvent(`${Y}-02-23`, '寒假结束 · 返校', { allDay: true, cat: 'personal', notes: '买好车票，提前整理宿舍。' });
addEvent(`${Y}-03-12`, '植树节志愿活动', {
  start: '09:00', end: '11:00', cat: 'activity', loc: '校园北门', notes: '记得带手套和水杯。',
});
addEvent(qingming, '清明 · 玄武湖踏青', {
  allDay: true, cat: 'personal', loc: '玄武湖公园', notes: '带上相机和野餐垫。',
});
addEvent(`${Y}-04-18`, '春季趣味运动会', {
  start: '09:00', end: '12:00', cat: 'activity', loc: '体育场', notes: '报名了三人四足和拔河。',
});
addEvent(`${Y}-04-25`, '社团春季晚会', {
  start: '19:00', end: '21:00', cat: 'club', loc: '大学生活动中心', notes: '负责现场摄影。',
});
addEvent(`${Y}-05-01`, '五一 · 苏州旅行', { allDay: true, cat: 'personal', loc: '苏州', notes: '第一天：拙政园、平江路。' });
addEvent(`${Y}-05-02`, '五一 · 苏州旅行', { allDay: true, cat: 'personal', loc: '苏州', notes: '第二天：虎丘、山塘街。' });
addEvent(`${Y}-05-03`, '五一 · 苏州旅行', { allDay: true, cat: 'personal', loc: '苏州', notes: '第三天：苏州博物馆，下午返程。' });
addEvent(`${Y}-05-20`, '社团换届大会', {
  start: '19:00', end: '21:00', cat: 'club', loc: '活动中心 302', notes: '准备三分钟竞选发言。',
});
addEvent(`${Y}-06-13`, '英语水平测试（模拟）', {
  start: '09:00', end: '11:20', cat: 'course', loc: '教学楼 B-108', notes: '按正式流程完成听力、阅读与写作。',
});
addEvent(duanwu, '端午 · 回家', { allDay: true, cat: 'personal', imp: true, notes: '和爸妈一起吃粽子。' });
addEvent(`${Y}-06-21`, '整理学期笔记', { start: '14:00', end: '17:00', cat: 'personal', loc: '宿舍', notes: '归档各科课件与错题。' });
addEvent(`${Y}-06-26`, '学期散伙饭', { start: '18:00', end: '20:00', cat: 'activity', loc: '学校南门 · 烤肉店' });

// 暑期实习：7 月 6 日起连续 4 周，每个工作日 09:00–17:00
const internshipStart = mondayOnOrAfter(`${Y}-07-06`);
for (let week = 0; week < 4; week++) {
  for (let day = 0; day < 5; day++) {
    addEvent(addDays(internshipStart, week * 7 + day), '暑期实习', {
      start: '09:00', end: '17:00', cat: 'work', loc: '启明科技 · 研发中心',
      notes: '前端页面开发与测试；每周五提交周报。',
    });
  }
}

// 数学建模培训与竞赛
const modelingStart = mondayOnOrAfter(`${Y}-08-10`);
for (let day = 0; day < 5; day++) {
  addEvent(addDays(modelingStart, day), '数学建模培训', {
    start: '09:00', end: '12:00', cat: 'course', loc: '数学楼 203', notes: '学习优化模型与论文写作。',
  });
}
addEvent(`${Y}-08-15`, '数学建模竞赛（第一天）', {
  start: '08:00', end: '20:00', cat: 'course', imp: true, loc: '数学楼 203',
  notes: '三人一队，三天完成建模、求解与论文。',
});
addEvent(`${Y}-08-16`, '数学建模竞赛（第二天）', {
  start: '08:00', end: '20:00', cat: 'course', imp: true, loc: '数学楼 203', notes: '完成模型求解与结果检验。',
});
addEvent(`${Y}-08-22`, '爬紫金山', { allDay: true, cat: 'sport', loc: '紫金山', notes: '早上 7 点地铁站集合。' });
addEvent(`${Y}-09-06`, '返校报到', { allDay: true, cat: 'personal', notes: '新学期，新开始。' });
addEvent(zhongqiu, '中秋 · 家庭聚餐', {
  allDay: true, cat: 'personal', imp: true, notes: '晚上一起吃团圆饭、赏月。',
});
addEvent(guoqing, '国庆 · 回家', { allDay: true, cat: 'personal', imp: true, notes: '陪家人好好吃几顿饭。' });
addEvent(`${Y}-10-03`, '高中同学聚会', {
  start: '18:00', end: '21:00', cat: 'personal', loc: '老地方餐厅', notes: '好久不见，聊聊各自的近况。',
});
addEvent(`${Y}-10-05`, '徒步 · 紫金山', { start: '08:00', end: '15:00', cat: 'sport', loc: '紫金山' });
addEvent(`${Y}-10-07`, '国庆 · 返校', { allDay: true, cat: 'personal' });
addEvent(chongyang, '重阳 · 登高', {
  start: '09:00', end: '12:00', cat: 'sport', loc: '栖霞山', notes: '陪爷爷奶奶一起爬山。',
});
addEvent(`${Y}-10-23`, '社团秋季招新', {
  allDay: true, cat: 'club', loc: '大学生活动中心前广场', notes: '摊位布置 8:30 到位。',
});
addEvent(`${Y}-10-31`, '创新项目开题答辩', {
  start: '14:00', end: '16:00', cat: 'work', imp: true, loc: '创新创业中心',
  notes: '准备 6 页开题报告和演示 demo。',
});

// 社团例会：9 月 17 日起每周四 19:00–20:30（国庆假期当周暂停）
for (let date = `${Y}-09-17`; date <= `${Y}-12-17`; date = addDays(date, 7)) {
  if (date >= guoqing && date <= addDays(guoqing, 6)) continue;
  addEvent(date, '社团例会', {
    start: '19:00', end: '20:30', cat: 'club', loc: '活动中心 302',
    notes: '总结本周工作，安排下周任务。',
  });
}

addEvent(`${Y}-11-07`, '校园马拉松（迷你组）', {
  start: '08:00', end: '11:00', cat: 'sport', imp: true, loc: '校园环路', notes: '5 公里完赛目标 28 分钟。',
});
addEvent(`${Y}-11-17`, '高等数学期中考试', {
  start: '14:00', end: '16:00', cat: 'course', imp: true, loc: '逸夫楼 B-301', notes: '范围：第 1–5 章。',
});
addEvent(`${Y}-11-18`, '数据结构期中考试', {
  start: '14:00', end: '16:00', cat: 'course', imp: true, loc: '计算机楼 402',
  notes: '上机考试，范围为线性表、树与图。',
});
addEvent(`${Y}-11-26`, '课程项目中期答辩', {
  start: '14:00', end: '16:00', cat: 'course', loc: '计算机楼 402', notes: '展示智能日程管理原型与进度安排。',
});
addEvent(`${Y}-12-12`, '冬季长跑测试', {
  start: '09:00', end: '10:00', cat: 'sport', loc: '操场', notes: '体质测试项目，记得穿运动鞋。',
});
addEvent(`${Y}-12-13`, '高数期末复习（一）', { start: '14:00', end: '17:00', cat: 'personal', loc: '图书馆 4 楼' });
addEvent(`${Y}-12-17`, '数据结构实验验收', {
  start: '15:00', end: '16:00', cat: 'course', loc: '计算机楼 实验中心 3', notes: '现场演示最短路径实验。',
});
addEvent(`${Y}-12-18`, '小组项目展示', {
  start: '14:00', end: '16:00', cat: 'course', imp: true, loc: '计算机楼 402',
  notes: '展示智能日程管理原型，准备 8 分钟演示。',
});
addEvent(`${Y}-12-18`, '宿舍文化节晚会', {
  start: '19:00', end: '21:00', cat: 'activity', loc: '大学生活动中心', notes: '宿舍一起报了一个合唱节目。',
});

// ---------- 以演示日期为中心的一周（相对偏移编排） ----------
// 今天（演示日期）
addEvent(d(0), '室友生日', { allDay: true, cat: 'personal', notes: '记得订蛋糕，晚上一起吃饭。' });
addEvent(d(0), '图书馆自习', {
  start: '09:00', end: '10:30', cat: 'personal', loc: '图书馆 3 楼', notes: '复习多元函数微分学。',
});
addEvent(d(0), '英语六级模拟测试', {
  start: '14:00', end: '16:25', cat: 'course', imp: true, color: '#c0504d', loc: '教学楼 B-108',
  notes: '按正式考试流程完成整套真题。',
});
addEvent(d(0), '社团海报设计', {
  start: '15:00', end: '17:00', cat: 'club', loc: '活动中心 302', notes: '为元旦晚会设计主视觉海报。',
});
addEvent(d(0), '生日聚餐', {
  start: '19:00', end: '20:30', cat: 'personal', loc: '学校南门 · 火锅店', notes: '提前订 6 人桌。',
});
addEvent(d(0), '夜跑 5 公里', { start: '21:00', end: '22:00', cat: 'sport', loc: '操场', notes: '配速 6 分每公里。' });

// 明天
addEvent(d(1), '高数期末复习（二）', {
  start: '10:00', end: '12:00', cat: 'personal', imp: true, loc: '图书馆 3 楼', notes: '重做近三年的期末真题。',
});
addEvent(d(1), '完成实验报告：图的最短路径', {
  start: '14:00', end: '16:00', cat: 'course', loc: '宿舍', notes: '整理实验数据并画出对比图。',
});
addEvent(d(1), '电影夜 ·《星际穿越》', { start: '18:30', end: '20:30', cat: 'personal', loc: '宿舍' });

// 下周
addEvent(d(2), '高数答疑（期末复习）', {
  start: '19:00', end: '20:30', cat: 'course', loc: '逸夫楼 B-301', notes: '带上错题本，现场问助教。',
});
addEvent(d(3), '冬至 · 包饺子', {
  allDay: true, cat: 'personal', notes: '冬至大如年，和室友一起包饺子。',
});
addEvent(d(3), '数据结构期末复习', {
  start: '19:00', end: '21:00', cat: 'personal', loc: '图书馆 4 楼', notes: '梳理树、图与排序算法的常考题型。',
});
addEvent(d(4), '社团学期总结会', {
  start: '19:00', end: '20:30', cat: 'club', loc: '活动中心 302', notes: '复盘本学期活动，确定下学期分工。',
});
addEvent(d(3 + 2), '平安夜 · 交换礼物', {
  start: '19:30', end: '21:00', cat: 'activity', loc: '宿舍楼活动室', notes: '每人准备一份 30 元以内的小礼物。',
});
addEvent(d(6), '圣诞音乐会', {
  start: '19:30', end: '21:30', cat: 'activity', loc: '大礼堂', notes: '校交响乐团演出，凭票入场。',
});
addEvent(d(7), '图书馆还书', { start: '10:00', end: '11:30', cat: 'personal', loc: '图书馆 1 楼' });
addEvent(d(7), '课程论文写作', {
  start: '14:00', end: '17:30', cat: 'personal', imp: true, loc: '图书馆 4 楼',
  notes: '完成课程论文初稿，检查参考文献格式。',
});
addEvent(d(8), '高数期末复习（三）', { start: '09:00', end: '11:00', cat: 'personal', loc: '图书馆 3 楼' });
addEvent(d(8), '羽毛球', { start: '15:00', end: '17:00', cat: 'sport', loc: '体育馆', notes: '和室友约了场地。' });
addEvent(d(9), '元旦晚会彩排', { start: '18:30', end: '20:30', cat: 'activity', loc: '大学生活动中心' });
addEvent(d(10), '数据结构课程设计', {
  start: '09:00', end: '11:30', cat: 'personal', loc: '计算机楼 实验室 2', notes: '完成最短路径算法的可视化。',
});
addEvent(d(10), '线性代数期末复习', { start: '19:00', end: '21:00', cat: 'personal', loc: '图书馆 4 楼' });
addEvent(d(11), '学期总结与下学期计划', {
  start: '14:00', end: '16:00', cat: 'personal', loc: '图书馆 2 楼',
  notes: '复盘本学期的课程、社团与运动目标。',
});
addEvent(d(12), '社团元旦晚会', {
  start: '19:00', end: '22:00', cat: 'activity', imp: true, loc: '大学生活动中心', notes: '和社团伙伴一起跨年。',
});
addEvent(d(12), '跨年倒计时', {
  start: '22:30', end: '23:59', cat: 'personal', imp: true, color: '#e0674f', loc: '学校南门广场',
  notes: '一起数新年钟声。',
});
addEvent(d(13), '元旦 · 寒假开始', { allDay: true, cat: 'personal', imp: true, notes: '订好回家的车票，准备迎接寒假。' });

// 期末考试周
addEvent(d(16), '期末复习 · 高等数学', { start: '09:00', end: '11:30', cat: 'personal', loc: '图书馆 4 楼' });
addEvent(d(17), '期末考试 · 高等数学', {
  start: '08:30', end: '10:30', cat: 'course', imp: true, loc: '逸夫楼 B-301', notes: '闭卷考试，可带计算器。',
});
addEvent(d(18), '期末复习 · 数据结构', { start: '14:00', end: '16:00', cat: 'personal', loc: '图书馆 3 楼' });
addEvent(d(19), '期末考试 · 数据结构', {
  start: '14:00', end: '16:00', cat: 'course', imp: true, loc: '计算机楼 402', notes: '闭卷考试，重点看树与图。',
});
addEvent(d(20), '期末考试 · 大学英语', {
  start: '10:00', end: '12:00', cat: 'course', imp: true, loc: '外语楼 305', notes: '含听力部分，提前调试耳机。',
});
addEvent(d(21), '考后放松 · 看电影', { start: '18:00', end: '20:00', cat: 'personal', loc: '万达影城' });
addEvent(d(23), '回家 · 寒假', { allDay: true, cat: 'personal', imp: true, loc: '家', notes: '到家先陪爸妈吃顿饭。' });

// 按日期排序，保证保存结果稳定易读
events.sort((a, b) => a.date.localeCompare(b.date) || (a.event.createdAt || '').localeCompare(b.event.createdAt || ''));
const eventsData = {
  version: 1,
  events: events.map(item => ({ ...item.event, date: item.date })),
  categories: eventCategories,
};
// 让 date 字段排在 id 之后，与 store 保存的字段顺序一致
eventsData.events = events.map(({ date, event }) => {
  const { id, title, categoryId, color, location, notes, allDay, startTime, endTime, important, origin, createdAt, updatedAt } = event;
  return {
    id, title, ...(categoryId !== undefined ? { categoryId } : {}), ...(color !== undefined ? { color } : {}),
    location, notes, date, allDay, startTime, endTime, important, ...(origin ? { origin } : {}), createdAt, updatedAt,
  };
});

// ---------- 任务 ----------
const taskCategories = [
  { id: 'task-study', name: '学习', color: '#5387c4' },
  { id: 'task-work', name: '工作', color: '#9271c2' },
  { id: 'task-life', name: '生活', color: '#519c72' },
  { id: 'task-club', name: '社团', color: '#d9647a' },
];

const tasks = [];
function addTask(def) {
  const completed = def.completed === true;
  const createdAt = def.createdAt || nextStamp();
  tasks.push({
    id: randomUUID(),
    title: def.title,
    dueDate: def.due || '',
    plannedDate: def.planned || '',
    categoryId: def.cat || '',
    important: def.imp === true,
    completed,
    createdAt,
    completedAt: completed ? def.completedAt : null,
  });
}
function hoursAgo(hours) {
  return new Date(Date.now() - Math.round(hours * 60 * 60 * 1000)).toISOString();
}

// 进行中的待办（故意覆盖：已逾期 / 今天 / 两天内 / 未来 7 天 / 更晚 / 无截止日期）
addTask({ title: '复习高数：多元函数微分学', due: d(0), planned: d(0), cat: 'task-study', imp: true });
addTask({ title: '整理读书笔记《人类简史》', due: d(0), planned: d(0), cat: 'task-life' });
addTask({ title: '买室友的生日礼物', due: d(0), planned: d(0), cat: 'task-life' });
addTask({ title: '给宿舍绿植浇水', due: d(1), cat: '' });
addTask({ title: '完成数据结构实验报告（图论）', due: d(1), planned: d(1), cat: 'task-study', imp: true });
addTask({ title: '准备小组项目答辩 PPT', due: d(2), planned: d(2), cat: 'task-study', imp: true });
addTask({ title: '背诵英语六级真题词汇 50 个', due: d(3), planned: d(3), cat: 'task-study' });
addTask({ title: '策划社团元旦晚会节目单', due: d(4), planned: d(4), cat: 'task-club', imp: true });
addTask({ title: '给家里打电话，商量回家车票', due: d(5), cat: 'task-life' });
addTask({ title: '预约图书馆研讨室', due: d(6), planned: d(5), cat: 'task-study' });
addTask({ title: '交本学期实验报告', due: d(7), planned: d(7), cat: 'task-study' });
addTask({ title: '提交高数作业第 12 章', due: d(-4), cat: 'task-study' });
addTask({ title: '归还借阅的《算法导论》', due: d(-3), cat: 'task-life' });
addTask({ title: '填写寒假社会实践报名表', due: d(-1), cat: 'task-study', imp: true });
addTask({ title: '复习线性代数第 1–3 章', due: d(10), planned: d(9), cat: 'task-study' });
addTask({ title: '预订寒假回家的高铁票', due: d(11), planned: d(10), cat: 'task-life', imp: true });
addTask({ title: '撰写课程论文提纲', due: d(15), planned: d(14), cat: 'task-study' });
addTask({ title: '准备高等数学期末考试', due: d(17), planned: d(15), cat: 'task-study', imp: true });
addTask({ title: '整理社团学期财务明细', due: d(20), planned: d(18), cat: 'task-club' });
addTask({ title: '更新个人简历', due: d(27), cat: 'task-work' });
addTask({ title: '研究暑期实习岗位', cat: 'task-work', imp: true });
addTask({ title: '读完《置身事内》', cat: 'task-life' });
addTask({ title: '学习 Markdown 写作', cat: 'task-study' });
addTask({ title: '整理手机相册、备份照片', cat: 'task-life' });

// 最近完成（24 小时内，会出现在任务页底部“最近完成”）
addTask({ title: '背单词 50 个', due: d(0), planned: d(0), cat: 'task-study', completed: true, completedAt: hoursAgo(5) });
addTask({ title: '取快递', due: d(0), cat: 'task-life', completed: true, completedAt: hoursAgo(2.75) });
addTask({ title: '打扫宿舍卫生', due: d(0), planned: d(0), cat: 'task-life', completed: true, completedAt: hoursAgo(1.33) });
addTask({ title: '交大学英语听力作业', due: d(0), cat: 'task-study', completed: true, completedAt: hoursAgo(0.5) });

// 更早完成（只在“已完成”视图里）
addTask({
  title: '高数第 11 章习题', due: d(-2), planned: d(-2), cat: 'task-study',
  completed: true, completedAt: localIso(d(-2), '22:10'),
});
addTask({
  title: '社团例会纪要', due: d(-3), planned: d(-3), cat: 'task-club',
  completed: true, completedAt: localIso(d(-3), '21:05'),
});
addTask({
  title: '买洗衣液', due: d(-5), cat: 'task-life', completed: true, completedAt: localIso(d(-5), '20:15'),
});
addTask({
  title: '线性代数作业', due: d(-7), planned: d(-7), cat: 'task-study',
  completed: true, completedAt: localIso(d(-7), '23:00'),
});
addTask({
  title: '项目组周会纪要', due: d(-8), cat: 'task-work', completed: true, completedAt: localIso(d(-8), '17:30'),
});

const tasksData = { version: 1, tasks, categories: taskCategories };

// ---------- 复制程序文件（排除实际数据） ----------
async function pathExists(target) {
  try { await fs.access(target); return true; } catch { return false; }
}

async function listSize(directory) {
  let total = 0;
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    total += entry.isDirectory() ? await listSize(full) : (await fs.stat(full)).size;
  }
  return total;
}

const DEMO_README = `\uFEFFCalender 演示版说明

这个包是「Calender」的免安装演示版，内置了一份虚构的示例日程与待办清单，打开即可体验日历、周视图、年度视图、任务清单与计划等各项功能。

· 所有日程、课程、任务均为虚构示例，与任何真实个人信息无关。
· 演示数据围绕 ${ANCHOR} 这一周编排（对应学期为 ${Y - 1}-${Y} 学年第二学期与 ${Y}-${Y + 1} 学年第一学期）。如果打开时日期已经变化，月历默认停在当前月份，数据可能显得较少；可以在年度视图中查看 ${Y} 年和 ${Y + 1} 年的完整示例，或切换到 ${Y} 年 12 月查看。
· 想从空白日历开始使用：先关闭程序，再删除本文件夹下的 data 文件夹，重新打开即得到空的日历和清单。
· 数据保存在本文件夹下的 data 目录中（events.json 为日程，tasks.json 为任务）。这里是独立的演示数据，不会影响其他地方的数据；在程序里修改只会写入这份 data 目录。
· 这是一份免安装版，复制或移动时请保留整个 Calender-演示版 文件夹；Windows 首次运行可能提示“未知发布者”，点击“更多信息 → 仍要运行”即可。
`;

async function fileDigest(file) {
  return createHash('sha256').update(await fs.readFile(file)).digest('hex');
}

async function syncDirectory(source, target, skip) {
  await fs.mkdir(target, { recursive: true });
  for (const entry of await fs.readdir(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    if (skip.has(path.resolve(from))) continue;
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) { await syncDirectory(from, to, skip); continue; }
    if (!entry.isFile()) continue;
    const sourceStat = await fs.stat(from);
    let targetStat = null;
    try { targetStat = await fs.stat(to); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (targetStat && targetStat.size === sourceStat.size && await fileDigest(from) === await fileDigest(to)) continue;
    const temporary = `${to}.sync-${process.pid}-${Date.now()}.tmp`;
    await fs.copyFile(from, temporary);
    await fs.rename(temporary, to);
  }
}

async function isPolluted(directory) {
  try {
    const entries = await fs.readdir(path.join(directory, 'data'));
    return entries.some(name => name !== 'events.json' && name !== 'tasks.json');
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function main() {
  if (!(await pathExists(path.join(sourceDir, 'Calender.exe'))) || !(await pathExists(path.join(sourceDir, 'resources', 'app', 'app', 'main.cjs')))) {
    throw new Error('找不到 release/Calender 发布目录，请先运行 node scripts/build.cjs');
  }
  // 仅处理本脚本自己生成的两个输出，绝不触碰 release/Calender
  if (!outDir.startsWith(path.join(root, 'release', 'Calender-')) || !zipPath.startsWith(path.join(root, 'release', 'Calender-'))) {
    throw new Error('输出路径异常，已中止');
  }
  const hadOutput = await pathExists(outDir);
  if (hadOutput && await isPolluted(outDir)) {
    // 演示目录被运行过后会混入 Chromium 缓存/状态文件；不直接删除，改名留档后重新复制一份干净目录。
    const backup = path.join(path.dirname(outDir), `${path.basename(outDir)}-旧运行缓存-${Date.now()}`);
    await fs.rename(outDir, backup);
    console.log(`旧演示目录混入了运行缓存，已改名保留：${backup}（不再需要时可手动删除）`);
  }
  const skipSource = new Set([path.join(sourceDir, 'data'), path.join(sourceDir, '.icon-stamp')].map(item => path.resolve(item)));
  if (await pathExists(outDir)) {
    // 原地同步程序文件：内容相同的文件跳过；有变化的先复制为临时文件再原子改名覆盖，
    // 不经过删除接口，重复运行不会触碰已有的演示 data。
    await syncDirectory(sourceDir, outDir, skipSource);
  } else {
    await fs.cp(sourceDir, outDir, { recursive: true, filter: source => !skipSource.has(path.resolve(source)) });
  }

  // 写入演示数据（全新目录，不复制实际数据）
  const dataDirectory = path.join(outDir, 'data');
  await fs.mkdir(dataDirectory, { recursive: true });
  await fs.writeFile(path.join(dataDirectory, 'events.json'), JSON.stringify(eventsData, null, 2), 'utf8');
  await fs.writeFile(path.join(dataDirectory, 'tasks.json'), JSON.stringify(tasksData, null, 2), 'utf8');
  await fs.writeFile(path.join(outDir, '演示数据说明.txt'), DEMO_README, 'utf8');

  // 用应用自己的存储类校验，确保演示数据能被正常读入
  const loadedEvents = await new EventStore(dataDirectory).read();
  await new TaskStore(dataDirectory).read();
  if (loadedEvents.length !== eventsData.events.length) throw new Error('日程校验数量不一致');
  if (!(await pathExists(path.join(outDir, 'data', 'events.json'))) || await pathExists(path.join(outDir, 'data', 'Cache'))) {
    throw new Error('演示数据目录状态异常');
  }

  console.log(`演示日程：${loadedEvents.length} 条（其中课程 ${courseEventCount} 条，个人/工作/运动/活动/社团 ${loadedEvents.length - courseEventCount} 条）`);
  console.log(`演示任务：${tasksData.tasks.length} 条，日程种类 ${eventCategories.length} 个，待办分类 ${taskCategories.length} 个`);
  console.log(`演示日程日期范围：${eventsData.events[0].date} ~ ${eventsData.events[eventsData.events.length - 1].date}`);
  console.log(`已生成：${outDir}（${(await listSize(outDir) / 1024 / 1024).toFixed(1)} MB）`);

  if (noZip) return;

  // 打包 zip：优先使用环境变量 PYTHON，其次本机 Python 路径，再退回 PATH 里的 python
  const pythonCandidates = [process.env.PYTHON, 'D:\\python\\Python312\\python.exe', 'python'].filter(Boolean);
  const python = pythonCandidates.find(candidate => candidate === 'python' || fssync.existsSync(candidate));
  if (!python) { console.warn('未找到 Python，已跳过 zip 打包；可直接压缩 release/Calender-演示版 文件夹。'); return; }
  const zipScript = [
    'import os, sys, zipfile',
    'src, dst, root = sys.argv[1], sys.argv[2], sys.argv[3]',
    'with zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED, compresslevel=6, allowZip64=True) as archive:',
    '    for base, dirs, files in os.walk(src):',
    '        dirs.sort(); files.sort()',
    '        for name in files:',
    '            full = os.path.join(base, name)',
    '            rel = os.path.relpath(full, src).replace(os.sep, "/")',
    '            archive.write(full, root + "/" + rel)',
    'print(os.path.getsize(dst))',
  ].join('\n');
  const result = spawnSync(python, ['-c', zipScript, outDir, zipPath, SHARE_ROOT_NAME], { encoding: 'utf8' });
  if (result.status !== 0) {
    console.warn(`zip 打包失败：${(result.stderr || result.error?.message || '').trim()}`);
    return;
  }
  const zipSize = Number(result.stdout.trim());
  console.log(`已打包：${zipPath}（${(zipSize / 1024 / 1024).toFixed(1)} MB）`);
}

main().catch(error => {
  console.error(error.stack || error.message || error);
  process.exitCode = 1;
});
