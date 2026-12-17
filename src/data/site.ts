// Personal details for the About page (`src/pages/about/index.astro`), the maker card at the foot
// of the home page, and the site-wide layout.

/** The name signs the footer and the default meta description; name and role head the About page; `photoCredit` captions its photo. */
export const person = {
  name: 'Prajwal Prathiksh',
  role: 'Scientific computing and ML · MS CSEM at UT Austin',
  email: 'prajwal.prathiksh@my.utexas.edu',
  photoCredit: 'Vibha Kurpad',
};

/** Contact and profile links on the About page, in display order; the email link is added separately. */
export const links = [
  { label: 'GitHub', href: 'https://github.com/Prajwal-Prathiksh' },
  { label: 'LinkedIn', href: 'https://www.linkedin.com/in/prajwal-prathiksh' },
  { label: 'Google Scholar', href: 'https://scholar.google.com/citations?user=ND3Lt20AAAAJ' },
  { label: 'CV', href: '/documents/prajwal-cv.pdf' },
  { label: 'Resume', href: '/documents/prajwal-resume.pdf' },
];

/** Positions on the About page, newest first; `when` is display text, not a parsed date. */
export const experience = [
  {
    title: 'Software Engineer Intern, Scientific AI & Computer Vision',
    org: 'KLA',
    when: '2026',
  },
  {
    title: 'Graduate Researcher with Prof. George Biros',
    org: 'Oden Institute, UT Austin',
    when: '2025 – now',
  },
  {
    title: 'Data Scientist, Global Finance Analytics',
    org: 'Anheuser-Busch InBev',
    when: '2023 – 2025',
  },
  {
    title: "Master's thesis on SPH turbulence models with Prof. Prabhu Ramachandran",
    org: 'IIT Bombay',
    when: '2022 – 2023',
  },
];

/** Degrees on the About page, newest first. */
export const education = [
  {
    title: 'MS, Computational Science, Engineering, and Mathematics',
    org: 'Oden Institute, UT Austin',
    when: '2025 – 2027',
  },
  {
    title: 'Dual Degree (BTech + MTech), Aerospace Engineering',
    org: 'IIT Bombay',
    when: '2018 – 2023',
  },
];

/** Publications on the About page, newest first; `href` is optional and makes the title a link. */
export const publications = [
  {
    title: 'Autonomous star identification algorithm for tracking mode of star tracker',
    authors: 'K. Mishra, K. T. P. Prathiksh, et al.',
    venue: 'IAA-ISRO SMOPS 2023, Bangalore (extended abstract)',
    year: 2023,
  },
  {
    title: "Survey and analysis of payloads for missions on PSLV's orbital platform",
    authors: 'A. R. Ranade, A. Sikka, S. Bhansali, K. T. P. Prathiksh, et al.',
    venue: 'AIAA SciTech 2021 Forum',
    year: 2021,
    href: 'https://doi.org/10.2514/6.2021-0691',
  },
  {
    title: 'An approach to star tracker design for nano-satellite applications',
    authors: 'V. Katla, K. T. P. Prathiksh, et al.',
    venue: 'NCSSTA 2020, Thiruvananthapuram (extended abstract)',
    year: 2020,
  },
];

/** Open-source work listed on the About page: `href` is where to see it in use, `source` its repository. */
export const projects = [
  {
    title: 'epiphany',
    summary:
      'A Typst package for explanatory technical documents: a picture, plain words, then symbols, with storyboarded pseudocode. One source builds a PDF and a web page with live figures.',
    href: 'https://prajwal-prathiksh.github.io/epiphany/',
    source: 'https://github.com/Prajwal-Prathiksh/epiphany',
  },
  {
    title: 'Viewport',
    summary:
      'A calm, private Home screen for Google TV: a liquid-glass dock, a moving art gallery and a full-screen Now playing scene, with no internet access.',
    href: 'https://prajwal-prathiksh.github.io/viewport/',
    source: 'https://github.com/Prajwal-Prathiksh/viewport',
  },
];
