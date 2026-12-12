import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import CourseLayout, { CourseArt, LoadingCards } from './CourseLayout';
import { demoCourses, lessonCount } from './courseData';

export default function CourseCatalogPage() {
  const { user } = useAuth() || {};
  const [params, setParams] = useSearchParams();
  const demo = params.get('demo') === '1';
  const [offlineDemo, setOfflineDemo] = useState(false);
  const showDemo = demo || offlineDemo;

  const [categoryError, setCategoryError] = useState('');
  const search = params.get('search') || '';
  const category = params.get('category') || '';
  const page = Math.max(1, Number(params.get('page')) || 1);

  const [query, setQuery] = useState(search);
  const [courses, setCourses] = useState([]);
  const [categories, setCategories] = useState([]);
  const [meta, setMeta] = useState({ total: 0, totalPages: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Enrolled & completed courses for logged-in learner (Resume Learning - US3)
  const [myEnrollments, setMyEnrollments] = useState([]);
  const [enrollmentTab, setEnrollmentTab] = useState('all'); // 'all' | 'in_progress' | 'completed'

  const update = (changes) => {
    const next = new URLSearchParams(params);
    Object.entries(changes).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)));
    setParams(next);
  };

  useEffect(() => setQuery(search), [search]);
  useEffect(() => setCategories([]), [demo]);

  useEffect(() => {
    if (!user || showDemo) {
      setMyEnrollments([]);
      return undefined;
    }
    const controller = new AbortController();
    api
      .get('/enrollments/me', { signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) {
          setMyEnrollments(Array.isArray(res.data?.data) ? res.data.data : []);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setMyEnrollments([]);
      });
    return () => controller.abort();
  }, [user?.id, showDemo]);

  useEffect(() => {
    if (showDemo) return undefined;
    const controller = new AbortController();
    setCategoryError('');
    api
      .get('/categories', { signal: controller.signal })
      .then((response) => {
        if (!controller.signal.aborted) setCategories(response.data?.data || []);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setCategoryError(
            'Categories are unavailable. Please try again when the category API is ready.'
          );
        }
      });
    return () => controller.abort();
  }, [showDemo]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');

    const load = async () => {
      try {
        let data;
        let pagination;
        if (showDemo) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          const filtered = demoCourses.filter(
            (c) =>
              (!category || c.category.id === category) &&
              `${c.title} ${c.instructor.full_name}`
                .toLocaleLowerCase('vi')
                .includes(search.toLocaleLowerCase('vi'))
          );
          data = filtered.slice((page - 1) * 6, page * 6);
          pagination = { total: filtered.length, totalPages: Math.ceil(filtered.length / 6) };
          if (!controller.signal.aborted) {
            setCategories([...new Map(demoCourses.map((c) => [c.category.id, c.category])).values()]);
          }
        } else {
          const response = await api.get('/courses', {
            params: { search, page, limit: 6, categoryId: category || undefined },
            signal: controller.signal
          });
          data = response.data?.data || [];
          pagination = response.data?.pagination ||
            response.data?.meta || { total: data.length, totalPages: 1 };
        }
        if (!controller.signal.aborted) {
          setCourses(data);
          setMeta(pagination);
        }
      } catch (_err) {
        if (!controller.signal.aborted) {
          setError('Cannot connect to the server. Showing sample courses.');
          setOfflineDemo(true);
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };

    load();
    return () => controller.abort();
  }, [showDemo, search, category, page]);

  const inProgressEnrollments = myEnrollments.filter(
    (e) => e.status !== 'completed' && Number(e.progress_percent) < 100
  );
  const completedEnrollments = myEnrollments.filter(
    (e) => e.status === 'completed' || Number(e.progress_percent) >= 100
  );
  const filteredEnrollments =
    enrollmentTab === 'in_progress'
      ? inProgressEnrollments
      : enrollmentTab === 'completed'
      ? completedEnrollments
      : myEnrollments;

  const totalPages = Math.max(1, Number(meta.totalPages) || 1);
  const pageCount = Math.min(5, totalPages);
  const pageStart = Math.max(1, Math.min(page - 2, totalPages - pageCount + 1));
  const pageNumbers = Array.from({ length: pageCount }, (_, i) => pageStart + i);

  return (
    <CourseLayout>
      {!showDemo && categoryError && (
        <p className="course-banner" role="status">
          {categoryError}
        </p>
      )}

      <section className="catalog-hero">
        <div>
          <span className="course-eyebrow">KEEP EXPLORING</span>
          <h1>
            New knowledge.
            <br />
            <span>New possibilities.</span>
          </h1>
          <p>
            Find your next course, build practical skills
            <br className="desktop-break" /> and start your own learning journey.
          </p>
          <a className="course-button dark" href="#course-results">
            Explore courses <span>↓</span>
          </a>
        </div>
        <div className="hero-visual" aria-hidden="true">
          <span className="hero-ring" />
          <div className="hero-code">{'</>'}</div>
          <span className="hero-note">
            Learn to create
            <br />
            <strong>something different.</strong>
          </span>
          <span className="hero-star">✳</span>
        </div>
      </section>

      {/* My Learning Section: In-Progress & Completed Courses + Resume Learning */}
      {user && !showDemo && myEnrollments.length > 0 && (
        <section
          data-testid="my-learning-section"
          className="mt-10 bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-sm space-y-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <span className="course-eyebrow" style={{ marginBottom: '4px' }}>
                MY LEARNING
              </span>
              <h2 className="text-xl font-bold text-slate-900">Continue where you left off</h2>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {[
                { id: 'all', label: `All (${myEnrollments.length})` },
                { id: 'in_progress', label: `In Progress (${inProgressEnrollments.length})` },
                { id: 'completed', label: `Completed (${completedEnrollments.length})` }
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setEnrollmentTab(tab.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${
                    enrollmentTab === tab.id
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-700 border-slate-200 hover:border-emerald-700'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {filteredEnrollments.length === 0 ? (
            <p className="text-sm text-slate-500 py-4">
              No courses in this status category yet.
            </p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredEnrollments.map((enr) => {
                const pct = Math.min(100, Math.round(Number(enr.progress_percent) || 0));
                const isDone = enr.status === 'completed' || pct >= 100;
                return (
                  <article
                    key={enr.id}
                    data-testid={`enrolled-course-${enr.course_id}`}
                    className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 flex flex-col justify-between gap-4"
                  >
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded ${
                            isDone
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-blue-100 text-blue-800'
                          }`}
                        >
                          {isDone ? 'Completed' : 'In Progress'}
                        </span>
                        <span className="text-xs font-bold text-emerald-700">{pct}%</span>
                      </div>

                      <h3 className="text-sm font-bold text-slate-900 line-clamp-2">
                        {enr.course?.title || 'Enrolled Course'}
                      </h3>

                      <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-emerald-600 transition-all duration-300"
                          style={{ width: `${pct}%` }}
                        />
                      </div>

                      {enr.last_lesson?.title && (
                        <p className="text-xs text-slate-500 truncate">
                          Last lesson: {enr.last_lesson.title}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        data-testid={`resume-learning-btn-${enr.course_id}`}
                        to={`/workspace/${enr.course_id}`}
                        className="flex-1 text-center px-3 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold transition"
                      >
                        {isDone ? 'Review course →' : 'Resume learning →'}
                      </Link>
                      <Link
                        to={`/room/${enr.course_id}`}
                        className="px-3 py-2 rounded-lg bg-white hover:bg-slate-100 border border-slate-300 text-slate-800 text-xs font-semibold transition"
                      >
                        Live room
                      </Link>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      <section id="course-results" className="catalog-results">
        <div className="section-heading">
          <div>
            <span className="course-eyebrow">FOR YOU</span>
            <h2>Explore courses</h2>
          </div>
          <div className="catalog-tools">
            {offlineDemo && !demo && (
              <button
                type="button"
                className="course-button"
                onClick={() => {
                  setOfflineDemo(false);
                  setError('');
                }}
              >
                Retry connection ↻
              </button>
            )}
            <button
              type="button"
              hidden={offlineDemo && !demo}
              className="course-text-button"
              onClick={() => {
                setOfflineDemo(false);
                update({ demo: demo ? '' : '1', page: '', category: '', search: '' });
              }}
            >
              {demo ? 'Return to live courses' : offlineDemo ? '' : 'View sample courses ↗'}
            </button>
          </div>
        </div>

        {showDemo && (
          <p className="course-banner" role="status">
            {offlineDemo && !demo
              ? 'The server is unavailable. These are sample courses, not published content.'
              : 'You are viewing sample courses for preview purposes.'}
          </p>
        )}

        <form
          className="catalog-toolbar"
          onSubmit={(e) => {
            e.preventDefault();
            update({ search: query.trim(), page: '' });
          }}
        >
          <div className="course-search">
            <span aria-hidden="true">⌕</span>
            <input
              data-testid="catalog-search-input"
              aria-label="Search courses"
              placeholder="Search courses…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button data-testid="catalog-search-btn" className="course-button dark" type="submit">
              Search
            </button>
          </div>
          <select
            aria-label="Filter by category"
            value={category}
            onChange={(e) => update({ category: e.target.value, page: '' })}
          >
            <option value="">All categories</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </form>

        {loading ? (
          <LoadingCards />
        ) : error && !showDemo ? (
          <div className="course-empty" role="alert">
            <h3>Unable to connect</h3>
            <p>{error}</p>
            <button
              type="button"
              className="course-button dark"
              onClick={() => setOfflineDemo(true)}
            >
              View sample courses
            </button>
          </div>
        ) : (
          <>
            <p className="course-result-count">
              {meta.total} courses
              {search && <> for “{search}”</>}
            </p>
            {courses.length ? (
              <div className="course-grid">
                {courses.map((c) => (
                  <article className="course-card" key={c.id}>
                    <Link
                      tabIndex={-1}
                      aria-hidden="true"
                      to={`/courses/${c.id}${showDemo ? '?demo=1' : ''}`}
                    >
                      <CourseArt course={c} />
                    </Link>
                    <div className="course-card-body">
                      <span className="course-tag">{c.category?.name || 'Course'}</span>
                      <h3>
                        <Link to={`/courses/${c.id}${showDemo ? '?demo=1' : ''}`}>{c.title}</Link>
                      </h3>
                      <p>{c.description}</p>
                      <div className="course-teacher">
                        <span className="teacher-avatar">
                          {(c.instructor?.full_name || 'IN').split(' ').slice(-1)[0][0]}
                        </span>
                        {c.instructor?.full_name || 'Instructor not provided'}
                      </div>
                      <div className="course-card-bottom">
                        <span>
                          {c.chapters
                            ? `${lessonCount(c)} lessons`
                            : c._count?.chapters !== undefined
                            ? `${c._count.chapters} chapters`
                            : 'Explore curriculum'}
                        </span>
                        <Link to={`/courses/${c.id}${showDemo ? '?demo=1' : ''}`}>
                          View course ↗
                        </Link>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <div className="course-empty">
                <h3>No courses found</h3>
                <p>Try another search or select all categories.</p>
                <button
                  type="button"
                  className="course-button"
                  onClick={() => update({ search: '', category: '', page: '' })}
                >
                  Clear filters
                </button>
              </div>
            )}

            <nav className="course-pagination" aria-label="Course pagination">
              <span>
                Page {page} / {totalPages}
              </span>
              <div>
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => update({ page: String(page - 1) })}
                >
                  ← Previous
                </button>
                {pageNumbers.map((n) => (
                  <button
                    type="button"
                    key={n}
                    aria-current={n === page ? 'page' : undefined}
                    onClick={() => update({ page: String(n) })}
                  >
                    {n}
                  </button>
                ))}
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => update({ page: String(page + 1) })}
                >
                  Next →
                </button>
              </div>
            </nav>
          </>
        )}
      </section>
    </CourseLayout>
  );
}