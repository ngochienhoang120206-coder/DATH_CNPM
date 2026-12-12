import React from 'react';
import { Link, NavLink } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import NotificationBell from '../../components/interaction/NotificationBell';
import './courses.css';

export default function CourseLayout({ children }) {
  const { user } = useAuth() || {};
  const isInstructorOrAdmin = user?.role === 'instructor' || user?.role === 'admin';
  const isAdmin = user?.role === 'admin';

  return (
    <div className="courses-app">
      <header className="course-nav">
        <div className="course-container nav-inner flex-wrap">
          <Link className="course-brand" to="/">
            <span className="brand-symbol">L</span>learn<span className="brand-dot">.</span>
          </Link>

          <nav aria-label="Main navigation" className="flex-wrap">
            <NavLink to="/" end>
              Explore
            </NavLink>
            {user && <NavLink to="/assessments">Assessments</NavLink>}
            {isInstructorOrAdmin && <NavLink to="/instructor">Instructor studio</NavLink>}
            {isAdmin && <NavLink to="/admin">Admin console</NavLink>}
          </nav>

          <div
            className="course-nav-account"
            style={{ display: 'flex', alignItems: 'center', gap: '12px' }}
          >
            {user && <NotificationBell dark={false} />}
            <Link to={user ? '/profile' : '/login'} data-testid="nav-account-link">
              {user ? user.fullName || user.full_name || 'Profile' : 'Sign in'}{' '}
              <span aria-hidden="true">↗</span>
            </Link>
          </div>
        </div>
      </header>

      <main className="course-container course-main">{children}</main>

      <footer className="course-site-footer course-container">
        <Link className="course-brand" to="/">
          learn.
        </Link>
        <span>Learn something new. Create something great.</span>
      </footer>
    </div>
  );
}

export function CourseArt({ course }) {
  return (
    <div className={`course-art ${course.color || 'sky'}`}>
      {course.thumbnail_url ? (
        <img
          src={course.thumbnail_url}
          alt=""
          loading="lazy"
          onError={(e) => {
            e.currentTarget.hidden = true;
          }}
        />
      ) : null}
      <span className="art-orbit" aria-hidden="true" />
      <span className="art-label">{course.art || 'LEARN'}</span>
      <span className="art-caption">LEARN SOMETHING NEW ↗</span>
    </div>
  );
}

export function LoadingCards() {
  return (
    <div role="status" aria-label="Loading courses" className="course-grid">
      {[1, 2, 3, 4, 5, 6].map((n) => (
        <div className="course-skeleton" key={n}>
          <div />
          <p />
          <p />
          <p />
        </div>
      ))}
    </div>
  );
}