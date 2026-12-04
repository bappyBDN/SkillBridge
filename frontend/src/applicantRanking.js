function overallScore(application) {
  if (!hasSharedAssessment(application)) return null;
  const score = application.latest_assessment?.overall;
  if (score === null || score === undefined || score === "") return null;
  const number = Number(score);
  return Number.isFinite(number) ? number : null;
}

function hasSharedAssessment(application) {
  return Boolean(application?.results_shared && application.candidate_data_available !== false);
}

function appliedTime(application) {
  const value = application?.created;
  if (value === null || value === undefined || value === "") return 0;
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return numeric < 1e12 ? numeric * 1000 : numeric;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function verifiedSkillScore(application, skill) {
  if (!hasSharedAssessment(application)) return null;
  const scores = application?.verified_skill_scores || {};
  const key = Object.keys(scores).find((name) => name.toLocaleLowerCase() === skill.toLocaleLowerCase());
  if (key === undefined || scores[key] === null || scores[key] === "") return null;
  const score = Number(scores[key]);
  return Number.isFinite(score) ? score : null;
}

export function skillMatchSummary(application, skills) {
  const scores = skills
    .map((skill) => verifiedSkillScore(application, skill))
    .filter((score) => score !== null);
  const overall = overallScore(application);
  return {
    matched: scores.length,
    total: skills.length,
    average: scores.length
      ? scores.reduce((sum, score) => sum + score, 0) / scores.length
      : overall,
  };
}

function profileMatchCount(application, skills) {
  const matches = new Set(
    (application?.profile_skill_matches || []).map((skill) => String(skill).toLocaleLowerCase()),
  );
  return skills.filter((skill) => matches.has(skill.toLocaleLowerCase())).length;
}

export function sortApplicants(applications, {
  sortBy = "latest",
  selectedSkills = [],
  includeUnassessed = true,
  stageOrder = [],
} = {}) {
  const stages = new Map(stageOrder.map((stage, index) => [stage, index]));
  return applications
    .map((application, index) => ({ application, index, overall: overallScore(application) }))
    .filter(({ application }) => includeUnassessed || hasSharedAssessment(application))
    .sort((left, right) => {
      const leftAssessed = hasSharedAssessment(left.application);
      const rightAssessed = hasSharedAssessment(right.application);
      if (leftAssessed !== rightAssessed) return leftAssessed ? -1 : 1;

      const dateDifference = appliedTime(right.application) - appliedTime(left.application);
      if (!leftAssessed) {
        const matchDifference = profileMatchCount(right.application, selectedSkills) -
          profileMatchCount(left.application, selectedSkills);
        return matchDifference || dateDifference || left.index - right.index;
      }

      if (sortBy === "skills") {
        const leftMatch = skillMatchSummary(left.application, selectedSkills);
        const rightMatch = skillMatchSummary(right.application, selectedSkills);
        const coverageDifference = rightMatch.matched - leftMatch.matched;
        if (coverageDifference) return coverageDifference;
        const leftAverage = leftMatch.average;
        const rightAverage = rightMatch.average;
        if (leftAverage === null && rightAverage !== null) return 1;
        if (rightAverage === null && leftAverage !== null) return -1;
        if (leftAverage !== null && rightAverage !== null && rightAverage !== leftAverage) {
          return rightAverage - leftAverage;
        }
        return dateDifference || left.index - right.index;
      }
      if (sortBy === "stage") {
        const leftStage = stages.get(left.application.status) ?? Number.MAX_SAFE_INTEGER;
        const rightStage = stages.get(right.application.status) ?? Number.MAX_SAFE_INTEGER;
        return leftStage - rightStage || dateDifference || left.index - right.index;
      }
      if (sortBy === "latest") {
        return dateDifference || left.index - right.index;
      }
      if (left.overall === null && right.overall !== null) return 1;
      if (right.overall === null && left.overall !== null) return -1;
      return (right.overall ?? 0) - (left.overall ?? 0) || dateDifference || left.index - right.index;
    })
    .map(({ application }) => application);
}
