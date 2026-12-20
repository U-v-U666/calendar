(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CalenderLunar = factory();
})(globalThis, function () {
  'use strict';

  // 农历数据覆盖公历 1900–2100。表从农历 1899 年开始，保证 1900 年初的冬月、腊月也能换算。
  // LUNAR_INFO 每年一项：低 4 位为闰月月份（0 表示无闰月）；0x10000 表示闰月有 30 天；
  // 0x10000 >> m 表示第 m 个农历月有 30 天（否则 29 天）。
  const FIRST_LUNAR_YEAR = 1899;
  const LAST_LUNAR_YEAR = 2100;
  const FIRST_GREGORIAN_YEAR = 1900;
  const LAST_GREGORIAN_YEAR = 2100;
  const LUNAR_EPOCH = Date.UTC(1899, 1, 10); // 1899-02-10 为农历正月初一
  const DAY_MS = 86400000;

  const LUNAR_INFO = [
    0xab50, 0x4bd8, 0x4ae0, 0xa570, 0x54d5, 0xd260, 0xd950, 0x16554, 0x56a0, 0x9ad0, // 1899–1908
    0x55d2, 0x4ae0, 0xa5b6, 0xa4d0, 0xd250, 0x1d255, 0xb540, 0xd6a0, 0xada2, 0x95b0, // 1909–1918
    0x14977, 0x4970, 0xa4b0, 0xb4b5, 0x6a50, 0x6d40, 0x1ab54, 0x2b60, 0x9570, 0x52f2, // 1919–1928
    0x4970, 0x6566, 0xd4a0, 0xea50, 0x16a95, 0x5ad0, 0x2b60, 0x186e3, 0x92e0, 0x1c8d7, // 1929–1938
    0xc950, 0xd4a0, 0x1d8a6, 0xb550, 0x56a0, 0x1a5b4, 0x25d0, 0x92d0, 0xd2b2, 0xa950, // 1939–1948
    0xb557, 0x6ca0, 0xb550, 0x15355, 0x4da0, 0xa5b0, 0x14573, 0x52b0, 0xa9a8, 0xe950, // 1949–1958
    0x6aa0, 0xaea6, 0xab50, 0x4b60, 0xaae4, 0xa570, 0x5260, 0xf263, 0xd950, 0x5b57, // 1959–1968
    0x56a0, 0x96d0, 0x4dd5, 0x4ad0, 0xa4d0, 0xd4d4, 0xd250, 0xd558, 0xb540, 0xb6a0, // 1969–1978
    0x195a6, 0x95b0, 0x49b0, 0xa974, 0xa4b0, 0xb27a, 0x6a50, 0x6d40, 0xaf46, 0xab60, // 1979–1988
    0x9570, 0x4af5, 0x4970, 0x64b0, 0x74a3, 0xea50, 0x6b58, 0x5ac0, 0xab60, 0x96d5, // 1989–1998
    0x92e0, 0xc960, 0xd954, 0xd4a0, 0xda50, 0x7552, 0x56a0, 0xabb7, 0x25d0, 0x92d0, // 1999–2008
    0xcab5, 0xa950, 0xb4a0, 0xbaa4, 0xad50, 0x55d9, 0x4ba0, 0xa5b0, 0x15176, 0x52b0, // 2009–2018
    0xa930, 0x7954, 0x6aa0, 0xad50, 0x5b52, 0x4b60, 0xa6e6, 0xa4e0, 0xd260, 0xea65, // 2019–2028
    0xd530, 0x5aa0, 0x76a3, 0x96d0, 0x4afb, 0x4ad0, 0xa4d0, 0x1d0b6, 0xd250, 0xd520, // 2029–2038
    0xdd45, 0xb5a0, 0x56d0, 0x55b2, 0x49b0, 0xa577, 0xa4b0, 0xaa50, 0x1b255, 0x6d20, // 2039–2048
    0xada0, 0x14b63, 0x9370, 0x49f8, 0x4970, 0x64b0, 0x168a6, 0xea50, 0x6b20, 0x1a6c4, // 2049–2058
    0xaae0, 0x92e0, 0xd2e3, 0xc960, 0xd557, 0xd4a0, 0xda50, 0x5d55, 0x56a0, 0xa6d0, // 2059–2068
    0x55d4, 0x52d0, 0xa9b8, 0xa950, 0xb4a0, 0xb6a6, 0xad50, 0x55a0, 0xaba4, 0xa5b0, // 2069–2078
    0x52b0, 0xb273, 0x6930, 0x7337, 0x6aa0, 0xad50, 0x14b55, 0x4b60, 0xa570, 0x54e4, // 2079–2088
    0xd160, 0xe968, 0xd520, 0xdaa0, 0x16aa6, 0x56d0, 0x4ae0, 0xa9d4, 0xa2d0, 0xd150, // 2089–2098
    0xf252, 0xd520, // 2099–2100
  ];

  // 每年 24 个字符，依次为小寒、大寒、立春、雨水……大雪、冬至的日期（1–9、a–v 为 10–31）。
  const SOLAR_TERM_NAMES = [
    '小寒', '大寒', '立春', '雨水', '惊蛰', '春分', '清明', '谷雨',
    '立夏', '小满', '芒种', '夏至', '小暑', '大暑', '立秋', '处暑',
    '白露', '秋分', '寒露', '霜降', '立冬', '小雪', '大雪', '冬至',
  ];

  const SOLAR_TERM_DAYS = [
    '6k4j6l5k6l6m7n8n8n9o8n7m', '6l4j6l5l6m6m8n8o8o9o8n8m', '6l5j6l6l6m7m8o8o8o9o8n8n', '6l5k7m6l7m7m8o9o9o9o8n8n', '7l5k6l5k6l6m7n8n8n9o8n7m', // 1900–1904
    '6l4j6l5l6m6m8n8o8o9o8n8m', '6l5j6l6l6m6m8o8o8o9o8n8n', '6l5k7m6l7m7m8o9o9o9o8n8n', '7l5k6l5k6l6m7n8n8n9o8n7m', '6l4j6l5l6m6m8n8o8o9o8n8m', // 1905–1909
    '6l5j6l6l6m6m8o8o8o9o8n8n', '6l5k7m6l7m7m8o9o9o9o8n8n', '7l5k6l5k6l6m7n8n8n9o8m7m', '6k4j6l5l6m6m8n8o8n9o8n8m', '6l4j6l5l6m6m8o8o8o9o8n8n', // 1910–1914
    '6l5k6m6l6m7m8o8o9o9o8n8n', '6l5k6l5k6l6m7n8n8n8o8m7m', '6k4j6l5l6l6m8n8o8n9o8n8m', '6l4j6l5l6m6m8o8o8o9o8n8m', '6l5k6m6l6m7m8o8o9o9o8n8n', // 1915–1919
    '6l5k6l5k6l6m7n8n8n8o8m7m', '6k4j6l5k6l6m8n8o8n9o8n7m', '6l4j6l5l6m6m8o8o8o9o8n8m', '6l5j6l6l6m7m8o8o9o9o8n8n', '6l5k6l5k6l6m7n8n8n8o8m7m', // 1920–1924
    '6k4j6l5k6l6m8n8o8n9o8n7m', '6l4j6l5l6m6m8n8o8o9o8n8m', '6l5j6l6l6m7m8o8o9o9o8n8n', '6l5k6l5k6l6m7n8n8n8n7m7m', '6k4j6l5k6l6m7n8n8n9o8n7m', // 1925–1929
    '6l4j6l5l6m6m8n8o8o9o8n8m', '6l5j6l6l6m7m8o8o8o9o8n8n', '6l5k6l5k6l6l7n8n8n8n7m7m', '6k4j6l5k6l6m7n8n8n9o8n7m', '6l4j6l5l6m6m8n8o8o9o8n8m', // 1930–1934
    '6l5j6l6l6m6m8o8o8o9o8n8n', '6l5k6l5k6l6l7n8n8n8n7m7m', '6k4j6l5k6l6m7n8n8n9o8n7m', '6l4j6l5l6m6m8n8o8o9o8n8m', '6l5j6l6l6m6m8o8o8o9o8n8n', // 1935–1939
    '6l5k6l5k6l6l7n8n8n8n7m7m', '6k4j6l5k6l6m7n8n8n9o8n7m', '6l4j6l5l6m6m8n8o8o9o8n8m', '6l5j6l6l6m6m8o8o8o9o8n8n', '6l5k6l5k5l6l7n8n8n8n7m7m', // 1940–1944
    '6k4j6l5k6l6m7n8n8n8o8m7m', '6k4j6l5l6m6m8n8o8n9o8n8m', '6l4j6l5l6m6m8o8o8o9o8n8n', '6l5k5l5k5l6l7n7n8n8n7m7m', '5k4j6l5k6l6m7n8n8n8o8m7m', // 1945–1949
    '6k4j6l5k6l6m8n8o8n9o8n8m', '6l4j6l5l6m6m8o8o8o9o8n8n', '6l5k5l5k5l6l7n7n8n8n7m7m', '5k4j6l5k6l6m7n8n8n8o8m7m', '6k4j6l5k6l6m8n8o8n9o8n7m', // 1950–1954
    '6l4j6l5l6m6m8n8o8o9o8n8m', '6l5k5k5k5l6l7n7n8n8n7m7m', '5k4j6l5k6l6m7n8n8n8o8m7m', '6k4j6l5k6l6m7n8n8n9o8n7m', '6l4j6l5l6m6m8n8o8o9o8n8m', // 1955–1959
    '6l5j5k5k5l6l7n7n7n8n7m7m', '5k4j6l5k6l6l7n8n8n8n7m7m', '6k4j6l5k6l6m7n8n8n9o8n7m', '6l4j6l5l6m6m8n8o8o9o8n8m', '6l5j5k5k5l6l7n7n7n8n7m7m', // 1960–1964
    '5k4j6l5k6l6l7n8n8n8n7m7m', '6k4j6l5k6l6m7n8n8n9o8n7m', '6l4j6l5l6m6m8n8o8o9o8n8m', '6l5j5k5k5l5l7n7n7n8n7m7m', '5k4j6l5k6l6l7n8n8n8n7m7m', // 1965–1969
    '6k4j6l5k6l6m7n8n8n9o8n7m', '6l4j6l5l6m6m8n8o8o9o8n8m', '6l5j5k5k5l5l7n7n7n8n7m7m', '5k4j6l5k5l6l7n8n8n8n7m7m', '6k4j6l5k6l6m7n8n8n9o8n7m', // 1970–1974
    '6l4j6l5l6m6m8n8o8n9o8n8m', '6l5j5k4k5l5l7n7n7n8n7m7m', '5k4j6l5k5l6l7n7n8n8n7m7m', '6k4j6l5k6l6m7n8n8n8o8n7m', '6k4j6l5l6l6m8n8o8n9o8n8m', // 1975–1979
    '6l5j5k4k5l5l7n7n7n8n7m7m', '5k4j6l5k5l6l7n7n8n8n7m7m', '6k4j6l5k6l6m7n8n8n8o8m7m', '6k4j6l5k6l6m8n8o8n9o8n8m', '6l4j5k4k5l5l7m7n7n8n7m7m', // 1980–1984
    '5k4j5l5k5l6l7n7n8n8n7m7m', '5k4j6l5k6l6m7n8n8n8o8m7m', '6k4j6l5k6l6m7n8o8n9o8n7m', '6l4j5k4k5l5l7m7n7n8n7m7l', '5k4j5k5k5l6l7n7n7n8n7m7m', // 1985–1989
    '5k4j6l5k6l6l7n8n8n8o8m7m', '6k4j6l5k6l6m7n8n8n9o8n7m', '6l4j5k4k5l5l7m7n7n8n7m7l', '5k4i5k5k5l6l7n7n7n8n7m7m', '5k4j6l5k6l6l7n8n8n8n7m7m', // 1990–1994
    '6k4j6l5k6l6m7n8n8n9o8n7m', '6l4j5k4k5l5l7m7n7n8n7m7l', '5k4i5k5k5l5l7n7n7n8n7m7m', '5k4j6l5k6l6l7n8n8n8n7m7m', '6k4j6l5k6l6m7n8n8n9o8n7m', // 1995–1999
    '6l4j5k4k5l5l7m7n7n8n7m7l', '5k4i5k5k5l5l7n7n7n8n7m7m', '5k4j6l5k6l6l7n8n8n8n7m7m', '6k4j6l5k6l6m7n8n8n9o8n7m', '6l4j5k4k5l5l7m7n7n8n7m7l', // 2000–2004
    '5k4i5k5k5l5l7n7n7n8n7m7m', '5k4j6l5k5l6l7n7n8n8n7m7m', '6k4j6l5k6l6m7n8n8n9o8n7m', '6l4j5k4k5l5l7m7n7m8n7m7l', '5k4i5k4k5l5l7n7n7n8n7m7m', // 2005–2009
    '5k4j6l5k5l6l7n7n8n8n7m7m', '6k4j6l5k6l6m7n8n8n8o8n7m', '6l4j5k4k5k5l7m7n7m8n7m7l', '5k4i5k4k5l5l7m7n7n8n7m7m', '5k4j6l5k5l6l7n7n8n8n7m7m', // 2010–2014
    '6k4j6l5k6l6m7n8n8n8o8m7m', '6k4j5k4j5k5l7m7n7m8n7m7l', '5k3i5k4k5l5l7m7n7n8n7m7m', '5k4j5l5k5l6l7n7n8n8n7m7m', '5k4j6l5k6l6l7n8n8n8o8m7m', // 2015–2019
    '6k4j5k4j5k5l6m7m7m8n7m7l', '5k3i5k4k5l5l7m7n7n8n7m7l', '5k4j5k5k5l6l7n7n7n8n7m7m', '5k4j6l5k6l6l7n8n8n8o8m7m', '6k4j5k4j5k5l6m7m7m8n7m6l', // 2020–2024
    '5k3i5k4k5l5l7m7n7n8n7m7l', '5k4i5k5k5l5l7n7n7n8n7m7m', '5k4j6l5k6l6l7n8n8n8n7m7m', '6k4j5k4j5k5l6m7m7m8n7m6l', '5k3i5k4k5l5l7m7n7n8n7m7l', // 2025–2029
    '5k4i5k5k5l5l7n7n7n8n7m7m', '5k4j6l5k6l6l7n8n8n8n7m7m', '6k4j5k4j5k5l6m7m7m8n7m6l', '5k3i5k4k5l5l7m7n7n8n7m7l', '5k4i5k5k5l5l7n7n7n8n7m7m', // 2030–2034
    '5k4j6l5k5l6l7n7n8n8n7m7m', '6k4j5k4j5k5l6m7m7m8n7m6l', '5k3i5k4k5l5l7m7n7n8n7m7l', '5k4i5k5k5l5l7n7n7n8n7m7m', '5k4j6l5k5l6l7n7n8n8n7m7m', // 2035–2039
    '6k4j5k4j5k5l6m7m7m8n7m6l', '5k3i5k4k5k5l7m7n7m8n7m7l', '5k4i5k4k5l5l7n7n7n8n7m7m', '5k4j6l5k5l6l7n7n8n8n7m7m', '6k4j5k4j5k5l6m7m7m7n7m6l', // 2040–2044
    '5k3i5k4j5k5l7m7n7m8n7m7l', '5k4i5k4k5l5l7m7n7n8n7m7m', '5k4j6l5k5l6l7n7n8n8n7m7m', '6k4j5k4j5k5k6m7m7m7n7l6l', '5j3i5k4j5k5l6m7m7m8n7m7l', // 2045–2049
    '5k3i5k4k5l5l7m7n7n8n7m7m', '5k4j5k5k5l6l7n7n7n8n7m7m', '5k4j5k4j5k5k6m7m7m7n7l6l', '5j3i5k4j5k5l6m7m7m8n7m7l', '5k3i5k4k5l5l7m7n7n8n7m7m', // 2050–2054
    '5k4j5k5k5l5l7n7n7n8n7m7m', '5k4j5k4j5k5k6m7m7m7n7l6l', '5j3i5k4j5k5l6m7m7m8n7m6l', '5k3i5k4k5l5l7m7n7n8n7m7l', '5k4j5k5k5l5l7n7n7n8n7m7m', // 2055–2059
    '5k4j5k4j5k5k6m7m7m7m6l6l', '5j3i5k4j5k5l6m7m7m8n7m6l', '5k3i5k4k5l5l7m7n7n8n7m7l', '5k4i5k5k5l5l7n7n7n8n7m7m', '5k4j5k4j5k5k6m7m7m7m6l6l', // 2060–2064
    '5j3i5k4j5k5l6m7m7m8n7m6l', '5k3i5k4k5l5l7m7n7n8n7m7l', '5k4i5k5k5l5l7n7n7n8n7m7m', '5k4j5k4j4k5k6m6m7m7m6l6l', '5j3i5k4j5k5l6m7m7m8n7m6l', // 2065–2069
    '5k3i5k4k5k5l7m7n7m8n7m7l', '5k4i5k5k5l5l7n7n7n8n7m7m', '5k4j5k4j4k5k6m6m7m7m6l6l', '5j3i5k4j5k5l6m7m7m7n7m6l', '5k3i5k4k5k5l7m7n7m8n7m7l', // 2070–2074
    '5k4i5k4k5l5l7m7n7n8n7m7m', '5k4j5k4j4k5k6m6m7m7m6l6l', '5j3i5k4j5k5l6m7m7m7n7m6l', '5k3i5k4j5k5l6m7n7m8n7m7l', '5k4i5k4k5l5l7m7n7n8n7m7m', // 2075–2079
    '5k4j5k4j4k5k6m6m7m7m6l6l', '5j3i5k4j5k5k6m7m7m7n7l6l', '5k3i5k4j5k5l6m7m7m8n7m7l', '5k3i5k4k5l5l7m7n7n8n7m7m', '5k4j4j4j4k5k6m6m6m7m6l6l', // 2080–2084
    '4j3i5k4j5k5k6m7m7m7n7l6l', '5j3i5k4j5k5l6m7m7m8n7m7l', '5k3i5k4k5l5l7m7n7n8n7m7m', '5k4j4j4j4k4k6m6m6m7m6l6l', '4j3i5k4j5k5k6m7m7m7n7l6l', // 2085–2089
    '5j3i5k4j5k5l6m7m7m8n7m6l', '5k3i5k4k5l5l7m7n7n8n7m7l', '5k4j4j4j4k4k6m6m6m7m6l6l', '4j3i5k4j5k5k6m7m7m7m6l6l', '5j3i5k4j5k5l6m7m7m8n7m6l', // 2090–2094
    '5k3i5k4k5l5l7m7n7n8n7m7l', '5k4i4j4j4k4k6m6m6m7m6l6l', '4j3i5k4j5k5k6m6m7m7m6l6l', '5j3i5k4j5k5l6m7m7m8n7m6l', '5k3i5k4k5l5l7m7n7n8n7m7l', // 2095–2099
    '5k4i5k5k5l5l7n7n7n8n7m7m', // 2100–2100
  ];

  const LUNAR_MONTH_NAMES = ['正', '二', '三', '四', '五', '六', '七', '八', '九', '十', '冬', '腊'];
  const LUNAR_DAY_PREFIXES = ['初', '十', '廿'];
  const LUNAR_DAY_DIGITS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];

  // 传统节日按农历月日登记（闰月不重复过节）；除夕在腊月最后一天单独判断。
  const LUNAR_FESTIVALS = {
    '1-1': '春节',
    '1-15': '元宵',
    '2-2': '龙抬头',
    '5-5': '端午',
    '7-7': '七夕',
    '7-15': '中元',
    '8-15': '中秋',
    '9-9': '重阳',
    '12-8': '腊八',
    '12-23': '小年',
  };

  // 常见公历节日；清明由节气表提供，不在此重复登记。
  const SOLAR_FESTIVALS = {
    '1-1': '元旦',
    '2-14': '情人节',
    '3-8': '妇女节',
    '3-12': '植树节',
    '4-1': '愚人节',
    '5-1': '劳动节',
    '5-4': '青年节',
    '6-1': '儿童节',
    '7-1': '建党节',
    '8-1': '建军节',
    '9-10': '教师节',
    '10-1': '国庆节',
    '12-24': '平安夜',
    '12-25': '圣诞节',
  };

  function monthDays(info, month) {
    return info & (0x10000 >> month) ? 30 : 29;
  }

  function lunarYearDays(info) {
    let total = 0;
    for (let month = 1; month <= 12; month++) total += monthDays(info, month);
    if (info & 0xf) total += info & 0x10000 ? 30 : 29;
    return total;
  }

  function getMonths(year) {
    if (!Number.isInteger(year) || year < FIRST_LUNAR_YEAR || year > LAST_LUNAR_YEAR) return [];
    const info = LUNAR_INFO[year - FIRST_LUNAR_YEAR];
    const months = [];
    for (let month = 1; month <= 12; month++) {
      const name = `${LUNAR_MONTH_NAMES[month - 1]}月`;
      months.push({ month, isLeapMonth: false, monthName: name, days: monthDays(info, month) });
      if (month === (info & 0xf)) months.push({ month, isLeapMonth: true, monthName: `闰${name}`, days: info & 0x10000 ? 30 : 29 });
    }
    return months;
  }

  function getSolar({ year, month, day, isLeapMonth = false } = {}) {
    if (!Number.isInteger(day) || day < 1 || typeof isLeapMonth !== 'boolean') return null;
    const months = getMonths(year);
    const index = months.findIndex(item => item.month === month && item.isLeapMonth === isLeapMonth);
    if (index < 0 || day > months[index].days) return null;
    let offset = day - 1;
    for (let y = FIRST_LUNAR_YEAR; y < year; y++) offset += lunarYearDays(LUNAR_INFO[y - FIRST_LUNAR_YEAR]);
    for (let m = 0; m < index; m++) offset += months[m].days;
    const date = new Date(LUNAR_EPOCH + offset * DAY_MS).toISOString().slice(0, 10);
    return date >= '1900-01-01' && date <= '2100-12-31' ? date : null;
  }

  function formatLunarDay(day) {
    if (day === 10) return '初十';
    if (day === 20) return '二十';
    if (day === 30) return '三十';
    return `${LUNAR_DAY_PREFIXES[Math.floor(day / 10)]}${LUNAR_DAY_DIGITS[(day % 10) - 1]}`;
  }

  // 公历日期（YYYY-MM-DD）换算为农历；超出 1900–2100 或格式非法时返回 null。
  function getLunar(date) {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    const [year, month, day] = date.split('-').map(Number);
    if (year < FIRST_GREGORIAN_YEAR || year > LAST_GREGORIAN_YEAR) return null;
    const timestamp = Date.UTC(year, month - 1, day);
    if (new Date(timestamp).toISOString().slice(0, 10) !== date) return null;
    let offset = Math.round((timestamp - LUNAR_EPOCH) / DAY_MS);
    if (offset < 0) return null;
    let lunarYear = FIRST_LUNAR_YEAR;
    let info = 0;
    for (; lunarYear <= LAST_LUNAR_YEAR; lunarYear++) {
      info = LUNAR_INFO[lunarYear - FIRST_LUNAR_YEAR];
      const days = lunarYearDays(info);
      if (offset < days) break;
      offset -= days;
    }
    if (lunarYear > LAST_LUNAR_YEAR) return null;
    const leapMonth = info & 0xf;
    let lunarMonth = 0;
    let isLeapMonth = false;
    let monthLength = 0;
    for (let m = 1; m <= 12; m++) {
      const days = monthDays(info, m);
      if (offset < days) {
        lunarMonth = m;
        monthLength = days;
        break;
      }
      offset -= days;
      if (m === leapMonth) {
        const leapDays = info & 0x10000 ? 30 : 29;
        if (offset < leapDays) {
          lunarMonth = m;
          isLeapMonth = true;
          monthLength = leapDays;
          break;
        }
        offset -= leapDays;
      }
    }
    if (!lunarMonth) return null;
    const lunarDay = offset + 1;
    const monthName = `${isLeapMonth ? '闰' : ''}${LUNAR_MONTH_NAMES[lunarMonth - 1]}月`;
    return {
      year: lunarYear,
      month: lunarMonth,
      day: lunarDay,
      isLeapMonth,
      monthName,
      dayName: formatLunarDay(lunarDay),
      isYearEnd: lunarMonth === 12 && lunarDay === monthLength && (isLeapMonth || leapMonth !== 12),
    };
  }

  // 返回当天的节气名称；不是节气或超出 1900–2100 时返回 null。
  function getTerm(date) {
    const [year, month, day] = date.split('-').map(Number);
    if (year < FIRST_GREGORIAN_YEAR || year > LAST_GREGORIAN_YEAR) return null;
    const row = SOLAR_TERM_DAYS[year - FIRST_GREGORIAN_YEAR];
    const first = (month - 1) * 2;
    if (parseInt(row[first], 36) === day) return SOLAR_TERM_NAMES[first];
    if (parseInt(row[first + 1], 36) === day) return SOLAR_TERM_NAMES[first + 1];
    return null;
  }

  // 月视图日期右上角要显示的内容：
  // 有节日或关键日时优先返回节日名（可多个，用于轮播），否则返回农历日；初一返回农历月名。
  const labelCache = new Map();
  function getLabels(date) {
    if (labelCache.has(date)) return labelCache.get(date);
    const labels = buildLabels(date);
    if (labelCache.size >= 2048) labelCache.clear();
    labelCache.set(date, labels);
    return labels;
  }

  function buildLabels(date) {
    const lunar = getLunar(date);
    if (!lunar) return [];
    const [, month, day] = date.split('-').map(Number);
    const items = [];
    const add = (text, kind) => {
      if (text && !items.some(item => item.text === text)) items.push({ text, kind });
    };
    let festival = '';
    if (!lunar.isLeapMonth) {
      festival = lunar.isYearEnd ? '除夕' : LUNAR_FESTIVALS[`${lunar.month}-${lunar.day}`] || '';
    }
    if (festival) add(festival, 'lunar-festival');
    const term = getTerm(date);
    if (term) add(term, 'term');
    add(SOLAR_FESTIVALS[`${month}-${day}`], 'solar-festival');
    if (items.length) return items;
    return [{ text: lunar.day === 1 ? lunar.monthName : lunar.dayName, kind: 'lunar' }];
  }

  return { getLunar, getSolar, getMonths, formatLunarDay, getTerm, getLabels, SUPPORTED_YEARS: [FIRST_GREGORIAN_YEAR, LAST_GREGORIAN_YEAR], LUNAR_YEARS: [FIRST_LUNAR_YEAR, LAST_LUNAR_YEAR] };
});
