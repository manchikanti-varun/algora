# CodeEdge

**Practice with a plan. See your progress.**

## What CodeEdge is

CodeEdge helps colleges run structured coding bootcamps and data structures and algorithms (DSA) programs. Trainers organize a course into chapters and release those chapters to a batch of students as the program moves forward. Students get a clear path from what they learned in class to problems they practice on their own. Trainers and coordinators can see who is keeping up and who needs help.

## Why we built it

Bootcamps often run on spreadsheets, shared problem lists and paper attendance sheets. Trainers cannot easily tell which students are stuck, and students are not sure what to practice next. CodeEdge puts the course plan, practice, progress and attendance in one place, so each person sees what they need.

## Who uses CodeEdge

CodeEdge has three kinds of accounts. Everyone signs in with a Google account.

- **Students** join a batch, follow the course and practice.
- **Trainers** run their own batches. A trainer account is created only after an admin approves the trainer's request.
- **Admins** (Super Admin) oversee the whole platform.

## For students

- **Course chapters.** Your batch's courses are split into chapters. Your trainer releases chapters over time, so you only see what is currently open.
- **Practice problems.** Each chapter lists problems with their difficulty. Each problem links to LeetCode, where you solve it.
- **Ask AI mentoring.** On a problem page you can ask for a hint, help getting started, a concept explained, or help with failing tests or a compile, runtime, time-limit or memory error. Hints come in four levels, from a nudge to a stronger clue. The mentor is built to guide you, and it refuses direct requests for a complete solution. Ask AI works only in chapters where your trainer has turned it on. It uses a limited number of credits per day, and the screen shows how many you have left.
- **Progress tracking.** Your dashboard shows the problems you have solved, by chapter and by difficulty, and how much of each course you have completed. See [LeetCode](#leetcode) for how solves are counted.
- **Leaderboard.** Compare your points with others in your batch's course. Points depend on difficulty (by default 10 for Easy, 20 for Medium and 30 for Hard, and an admin can change these values). You see the top three and your own rank. Other students appear by name only.
- **QR attendance.** Your profile menu shows a QR code that holds your roll number. Your trainer scans it at the session. Your Attendance page lists your morning and afternoon sessions as present or absent.
- **Chapter feedback.** When a trainer opens feedback for a chapter, you can submit your response.
- **Profile requests.** To change your name, mobile number, college or roll number, you submit a request with a reason. A trainer or admin reviews it.

## For trainers

Trainers see only the batches they are assigned to, and the students in those batches.

- **Batch management.** Create batches, set dates and status, and assign courses. Add students by roll number one at a time or by CSV upload. If a student has not signed up yet, the roll number waits as a pending enrollment and links when they register. Review student requests for profile changes and LeetCode links.
- **Chapter visibility.** Release or hide any chapter for a batch, one at a time or all together. Chapters are hidden until you release them. You can also turn Ask AI on or off per chapter, and open or close student feedback and export the responses as CSV.
- **Practice content.** Assign published courses to your batches and browse the problem library. Trainers with the course management permission (granted by an admin) can also create courses and chapters. They can add problems by LeetCode link, reorder them, and copy, move or archive them. AI Preparation drafts teaching guides for a chapter or problem, such as approaches, dry runs, common mistakes and expected student doubts. The drafts are AI-generated, so review them before teaching from them. Only trainers with the course management permission can regenerate or edit them.
- **Attendance.** Create morning or afternoon sessions for a batch. Scan student QR codes with any scanner, upload the scan file as CSV, and preview the result before you finalize. A downloadable template is provided. After finalizing, you can correct a record by giving a reason. Attendance reports cover daily, weekly and monthly views, a low-attendance list and a full register.
- **Student progress dashboards.** The overview, analytics and student pages show completion by batch, course, chapter and problem, each student's solves, rank and last verified solve, and the sync status of their LeetCode link. Batch leaderboards include roll numbers. Reports export as CSV or Excel for your batches.
- **AI usage.** See how much Ask AI your batch has used.

## For admins

- **Trainer approvals.** Trainers request access with their Google account, and an admin approves or rejects each request. Admins can suspend and reactivate trainers, and assign trainers to batches.
- **Role permissions.** Admins decide which trainers get the course management permission. Only admins can add colleges, import problems into the library, and suspend or reactivate student accounts. Admins see every batch, student and college.
- **Reporting and exports.** Admins have the same analytics, attendance and leaderboard views as trainers, across all colleges, plus course-wide leaderboards. Student, batch, course, chapter and problem reports export as CSV or Excel, as do attendance reports and Ask AI usage. Only an admin can export feedback with student names and roll numbers, and only an admin can delete feedback responses.
- **Program settings.** Admins set the points for each difficulty, control Ask AI (providers, daily credits and per-batch limits), and control the LeetCode connection.
- **Audit log.** Sign-ins, approvals, exports, chapter changes and many other actions are recorded and can be reviewed.

## LeetCode

CodeEdge's only platform integration is with LeetCode. It supports the following:

- **Problems.** Problems in a course must be LeetCode problems, added by their `leetcode.com/problems/...` link. Problem numbers, topics and difficulty come from an imported problem library.
- **Verified solves.** A student links their LeetCode username and agrees to let CodeEdge read it. A trainer or admin approves the link. CodeEdge then reads the student's public list of recently accepted submissions. It reads only the problem and the time of acceptance, and never reads code, passwords or private data. A problem counts as solved only when an accepted submission matches an assigned problem.
- **Updates.** Updates run automatically during the bootcamp's set hours. A student can also request an update. LeetCode shows only a student's latest 20 accepted submissions, so a long gap between updates can leave a student's progress incomplete. The leaderboard notes that students with an incomplete update may rank lower than their real activity.
- **Control and privacy.** Admins can switch the connection on or off and check its health. Students can withdraw consent, which deletes their LeetCode data in CodeEdge. Student pages never contact LeetCode directly.
